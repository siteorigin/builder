/**
 * The site's own code (#1485): markup for the <head> of every page, and a stylesheet loaded after every other. Both are
 * the author's, kept as typed in site.json, and checked here before they are kept, so neither can break the website
 * it goes into: the head markup holds only the elements a <head> can (the generator places it in the root layout's
 * <svelte:head>, for the published website alone), and the stylesheet parses as the website's build reads it (Vite's
 * build minifies CSS with lightningcss, which stops the build on a selector or block it cannot read).
 *
 * Neither check is a sandbox: a script in the head runs on every page of the published website, as its author means
 * it to. That is why both need Developer mode (pipeline/developer-mode.ts).
 */
import type { SiteDoc } from './types';
import { cssLiteralProblem } from './css-literals';

/** The most head markup a site keeps, in UTF-16 code units. */
export const HEAD_CODE_MAX = 32 * 1024;
/** The most CSS a site keeps, in UTF-16 code units. */
export const GLOBAL_CSS_MAX = 64 * 1024;

/** What is wrong with a piece of the site's code, and where: 1-based line and column. */
export interface CodeProblem {
  message: string;
  line: number;
  column: number;
}

/** A problem as a sentence that says where it is. */
export const codeProblemText = (what: string, p: CodeProblem): string => `${what}, line ${p.line}, column ${p.column}: ${p.message}`;

class Refusal {
  constructor(
    readonly message: string,
    readonly at: number
  ) {}
}

function located(text: string, at: number, message: string): CodeProblem {
  const before = text.slice(0, Math.max(0, Math.min(at, text.length)));
  const lines = before.split('\n');
  return { message, line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/** Runs a check that refuses with a Refusal, as a problem or null. */
function checked(text: string, check: () => void): CodeProblem | null {
  try {
    check();
    return null;
  } catch (e) {
    if (e instanceof Refusal) return located(text, e.at, e.message);
    // Past MAX_DEPTH a check refuses on its own; this is for a stack smaller than any check expects.
    if (e instanceof RangeError) return located(text, 0, 'This code nests too deeply to read.');
    throw e;
  }
}

const WS = /[\t\n\f\r ]/;
/** The markers Vite's build writes into its output and then replaces (__VITE_ASSET__…__): one typed by hand stops it. */
const VITE_MARKER = /__VITE_[A-Z_]*__/;
const VITE_MARKER_TEXT = (where: string) => `“__VITE_…__” is the website build’s own marker and cannot be in ${where}.`;
/** How deep blocks, and selectors inside :is() and the like, may nest in the site's CSS. */
const MAX_DEPTH = 64;

// ---------------------------------------------------------------------------
// Head markup
// ---------------------------------------------------------------------------

/** The elements head markup may hold. Everything else a page needs in its <head>, the website writes itself. */
const HEAD_ELEMENTS = new Set(['meta', 'link', 'script', 'style', 'noscript']);
/**
 * What a <noscript> in head markup may hold (#5208): what a head's <noscript> can, and the image or frame of a tracking
 * snippet's fallback for visitors without scripts (Meta Pixel's, Matomo's, Google Tag Manager's).
 */
const NOSCRIPT_ELEMENTS = new Set(['meta', 'link', 'style', 'img', 'iframe']);
/**
 * What puts a <noscript> at the start of the page's body instead (see headCodeByPlace): read without scripts, as a
 * crawler reads the page, an image or a frame in the head ends the head there, and the page's own title, description
 * and links after it would be read as the body's.
 */
const BODY_FALLBACK = new Set(['img', 'iframe']);
const VOID = new Set(['meta', 'link', 'img']);
const ONLY_HEAD = 'Head code holds only <meta>, <link>, <script>, <style> and <noscript> elements, and comments.';
const ONLY_NOSCRIPT =
  'A <noscript> in head code holds only <meta>, <link> and <style> elements, or only <img> and <iframe> elements, and comments.';

/** Why an element other than the four cannot be in head markup. */
function elementRefusal(name: string): string {
  if (name === 'html' || name === 'head' || name === 'body')
    return `Head code holds what goes inside <head>, without the <${name}> tag itself.`;
  if (name === 'title') return 'Each page’s <title> comes from its title and SEO settings, not head code.';
  if (name === 'base') return 'A <base> element would change where every link on the site leads.';
  return `<${name}> cannot go in the head. ${ONLY_HEAD}`;
}

/** Why an element cannot be in a <noscript> of head markup. */
function noscriptRefusal(name: string): string {
  if (name === 'noscript') return 'A <noscript> cannot hold another <noscript>.';
  if (name === 'script') return 'A <noscript> is read only where scripts do not run, so a <script> in it never would.';
  return `<${name}> cannot go in a <noscript> here. ${ONLY_NOSCRIPT}`;
}

/**
 * What is wrong with head markup, or null when it is fine: a strict reading of HTML, so a browser and Svelte's
 * hydration of the layout both read it as written. Every element is closed as HTML closes it (a <script> or <style> by
 * its own end tag), attributes are well formed, and nothing but those elements, comments and white space is there.
 */
export function headCodeProblem(text: string): CodeProblem | null {
  return checked(text, () => readHead(text));
}

/**
 * An element of head markup as read: its name, attributes (names in lower case, values as written) and where it is,
 * and for a <noscript>, the elements it holds.
 */
interface HeadElement {
  name: string;
  attrs: Map<string, string>;
  start: number;
  end: number;
  inner?: HeadElement[];
}

function readHead(src: string, elements?: HeadElement[]): void {
  if (src.length > HEAD_CODE_MAX)
    throw new Refusal(`Head code can be at most ${HEAD_CODE_MAX.toLocaleString('en')} characters long.`, HEAD_CODE_MAX);
  const nul = src.indexOf('\u0000');
  if (nul >= 0) throw new Refusal('Head code cannot hold a NUL character.', nul);
  const placeholder = src.search(/%sveltekit\./i);
  if (placeholder >= 0) throw new Refusal('“%sveltekit.” is SvelteKit’s own placeholder and cannot be in head code.', placeholder);
  const marker = src.search(VITE_MARKER);
  if (marker >= 0) throw new Refusal(VITE_MARKER_TEXT('head code'), marker);
  let i = 0;
  // The last raw-text element read, for the hint when text follows its end tag early.
  let lastRaw: string | null = null;
  while (i < src.length) {
    const c = src[i];
    if (WS.test(c)) {
      i++;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      i = readComment(src, i);
      lastRaw = null;
      continue;
    }
    if (c === '<' && /[a-zA-Z]/.test(src[i + 1] ?? '')) {
      const read = readElement(src, i);
      elements?.push({ name: read.name, attrs: read.attrs, start: i, end: read.end, inner: read.inner });
      i = read.end;
      lastRaw = read.raw ? read.name : null;
      continue;
    }
    if (c === '<' && src[i + 1] === '/') {
      const name = /^<\/([a-zA-Z][a-zA-Z0-9-]*)/.exec(src.slice(i))?.[1];
      throw new Refusal(name ? `</${name.toLowerCase()}> closes nothing.` : 'An end tag needs a name.', i);
    }
    if (c === '<' && (src[i + 1] === '!' || src[i + 1] === '?'))
      throw new Refusal(`Head code cannot hold a doctype or other declaration. ${ONLY_HEAD}`, i);
    // A script that writes "</script>" in a string ends there, and the rest of it reads as text.
    if (lastRaw)
      throw new Refusal(
        `Text follows </${lastRaw}>. A <${lastRaw}> ends at the first “</${lastRaw}” in it, even inside a string: write it as “<\\/${lastRaw}” there.`,
        i
      );
    throw new Refusal(`Text cannot go in the head. ${ONLY_HEAD}`, i);
  }
}

/** An attribute value as the browser reads it: its numeric character references (&#112;, &#x70;) and &amp; decoded. */
function decodedAttr(v: string): string {
  return v
    .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, hex: string | undefined, dec: string | undefined) =>
      String.fromCodePoint(Math.min(parseInt(hex ?? dec!, hex ? 16 : 10), 0x10ffff))
    )
    .replace(/&amp;/gi, '&');
}

/** The rest of a line, if nothing but space: what follows a comment that stands on a line of its own. */
const LINE_END = /[\t ]*(?:\r?\n|$)/y;

/**
 * Head markup as the website writes it: without its comments, those in a <noscript> too, which visitors never see, so
 * none can be taken for a marker Svelte's hydration looks for, or for the editor's own markup. Markup that does not pass its check is given back as it is.
 */
export function headCodeWithoutComments(text: string): string {
  if (headCodeProblem(text)) return text;
  let out = '';
  let from = 0;
  for (let i = 0; i < text.length;) {
    if (text.startsWith('<!--', i)) {
      const end = readComment(text, i);
      // A comment on a line of its own goes with its line.
      const lineStart = text.lastIndexOf('\n', i - 1) + 1;
      LINE_END.lastIndex = end;
      const after = LINE_END.exec(text);
      const alone = lineStart >= from && /^[\t ]*$/.test(text.slice(lineStart, i)) && after;
      out += text.slice(from, alone ? lineStart : i);
      i = from = alone ? end + after[0].length : end;
    } else if (text[i] === '<' && /[a-zA-Z]/.test(text[i + 1] ?? '')) {
      // A <noscript>'s comments go too.
      const read = readElement(text, i);
      for (const [start, end] of read.comments ?? []) {
        out += text.slice(from, start);
        from = end;
      }
      i = read.end;
    } else i++;
  }
  return (out + text.slice(from)).trim();
}

/** Whether an element of head markup goes at the start of the page's body: a <noscript> with an image or frame in it. */
const inBody = (el: HeadElement) => el.name === 'noscript' && !!el.inner?.some((e) => BODY_FALLBACK.has(e.name));

/**
 * Head markup as the website writes it while the site does not ask visitors for consent (see headCodeWithoutComments):
 * what goes in the <head>, and what goes at the start of the page's body: each <noscript> with an image or frame in it,
 * a tracking snippet's fallback, which in the head would end it early for a reader without scripts (BODY_FALLBACK).
 * Markup that does not pass its check is used for neither.
 */
export function headCodeByPlace(text: string): { head: string; body: string } {
  const clean = headCodeWithoutComments(text);
  const elements: HeadElement[] = [];
  if (!clean || checked(clean, () => readHead(clean, elements))) return { head: '', body: '' };
  if (!elements.some(inBody)) return { head: clean, body: '' };
  const markup = (els: HeadElement[]) => els.map((el) => clean.slice(el.start, el.end)).join('\n');
  return { head: markup(elements.filter((el) => !inBody(el))), body: markup(elements.filter(inBody)) };
}

/** The script types that only hold data the page reads, which load before the choice: structured data, import maps. */
const DATA_TYPES = new Set(['application/ld+json', 'application/json', 'importmap']);
/**
 * The handler of a stylesheet loaded without blocking the page (<link rel="preload" as="style" onload="this.rel=
 * 'stylesheet'">, or media="print" onload="this.media='all'"), its spaces aside, which does nothing else.
 */
const STYLESHEET_SWAP = /^(?:this\.onload=null;)?this\.(?:rel=(['"])stylesheet\1|media=(['"])all\2)(?:;this\.onload=null)?;?$/;
/** Link relations that reach out to another server, or fetch code, before anything on the page asks for it. */
const REACHES = new Set(['preconnect', 'dns-prefetch', 'prefetch', 'prerender', 'modulepreload']);

/** The stand-in for the website's own host, to tell an address on the website from one on another server. */
const OWN_HOST = 'so-self.invalid';

/**
 * Whether an address in head markup asks another server for something, resolved as a browser resolves it (white space,
 * backslashes and "//host" among them). A full address counts even when it is the Public URL's own: the website can
 * be served from elsewhere. It is read as on an HTTPS page and on an HTTP one ("https:host/…" names another server
 * only on the second). One spelt with a named character reference before its query (https&colon;//…), or one that
 * cannot be read here (a numeric reference the browser reads as another character), is the browser's to read, so it
 * counts too.
 */
function elsewhere(href: string): boolean {
  const address = decodedAttr(href);
  if (/&[a-z][a-z0-9]*;/i.test(address.split(/[?#]/)[0])) return true;
  try {
    return ['https:', 'http:'].some((page) => {
      const url = new URL(address, `${page}//${OWN_HOST}/`);
      return /^https?:$/.test(url.protocol) && url.host !== OWN_HOST;
    });
  } catch {
    return true;
  }
}

/**
 * Whether an element of head markup waits for the visitor's consent while the site asks for it: every script but
 * structured data and import maps (classic and module scripts, speculation rules, which fetch pages, and any type
 * SiteOrigin Studio does not know), links that connect to or fetch from another
 * server early (preconnect, dns-prefetch, prefetch, any preload but a stylesheet's or a font's, modulepreload),
 * stylesheets and style or font preloads from another server, which learns the visitor's IP address (see elsewhere),
 * any element with an event handler, and a <noscript> with anything but <meta> in it, so a visitor who says no sends
 * nothing to another server through those.
 * Verification <meta> tags, the website's own stylesheets and fonts, <style>, structured data (JSON, JSON-LD) and
 * import maps (which must stay where they are, before any module) load at once. What a stylesheet or <style> asks for
 * in turn (@import, url()) is not read.
 */
function waitsForConsent(el: HeadElement): boolean {
  const { name, attrs } = el;
  const attr = (k: string) => comparedAttr(el, k);
  // An event handler runs code, which can report a visit (onload="navigator.sendBeacon(…)"); the one a stylesheet
  // loaded without blocking the page uses only swaps itself in, so that stylesheet loads at once.
  const handlers = [...attrs.keys()].filter((k) => k.startsWith('on'));
  if (
    handlers.length &&
    !(name === 'link' && handlers.length === 1 && handlers[0] === 'onload' && STYLESHEET_SWAP.test(attr('onload').replace(/\s+/g, '')))
  )
    return true;
  // A <noscript> loads what it holds only for a visitor without scripts, who cannot say yes: one with anything but
  // <meta> in it (a tracking pixel wherever it points, or a stylesheet, whose @import and url() are not read) waits.
  if (name === 'noscript') return (el.inner ?? []).some((e) => e.name !== 'meta');
  // Only structured data and import maps load at once: every other script waits, whatever its type (one spelt with a
  // character reference, text&sol;javascript, is read by the browser and not here; a web bundle fetches its source).
  if (name === 'script') return !DATA_TYPES.has(attr('type'));
  if (name === 'link') {
    // Relations spelt with a character reference (&Tab;preload) are the browser's to read: the link waits.
    if (attr('rel').includes('&') || attr('as').includes('&')) return true;
    const rel = attr('rel').split(/[\t\n\f\r ]+/);
    // A preload fetches at once whatever it names (an image's srcset, a fetch to an endpoint): only a stylesheet's
    // or a font's loads before the choice.
    if (rel.some((r) => REACHES.has(r)) || (rel.includes('preload') && !['style', 'font'].includes(attr('as')))) return true;
    return (rel.includes('stylesheet') || rel.includes('preload')) && elsewhere(attrs.get('href') ?? '');
  }
  return false;
}

/** An attribute of a head element as the checks compare it: decoded, trimmed, in lower case. */
const comparedAttr = ({ attrs }: HeadElement, name: string) =>
  decodedAttr(attrs.get(name) ?? '')
    .trim()
    .toLowerCase();

/** Whether a held element may style the page, so its place among the head's styles matters. */
function mayStyle(el: HeadElement): boolean {
  if (el.name !== 'link') return el.name === 'style';
  const rel = comparedAttr(el, 'rel');
  // A handler can make any link a stylesheet (this.rel='stylesheet').
  return (
    el.attrs.has('onload') || rel.includes('&') || rel.split(/[\t\n\f\r ]+/).includes('stylesheet') || comparedAttr(el, 'as') === 'style'
  );
}

/** The name of the <meta> that keeps a held stylesheet's place, and the attribute on the held element that names it. */
export const CONSENT_SLOT_NAME = 'so-consent-slot';
export const CONSENT_SLOT_ATTR = 'data-so-consent-slot';

/**
 * Head markup as the website writes it while the site asks visitors for consent (see headCodeWithoutComments): what
 * loads at once, and what waits for the visitor to accept (waitsForConsent), each in its order, an element a line.
 * Where a stylesheet or <style> waits, or a preload that may become one, an inert slot stays in what loads at once,
 * and the held element names it (CONSENT_SLOT_ATTR): the website puts it back before the slot, so the rules after it
 * still win. A <noscript> that would wait is in neither: it loads only for a visitor without scripts, who cannot say
 * yes, and a visitor who accepts runs the script beside it instead. One with an image or frame in it always would
 * (waitsForConsent), so none is left for the body.
 * Markup that does not pass its check is used for neither.
 */
export function headCodeByConsent(text: string): { now: string; waits: string } {
  const { now, waits } = splitByConsent(text);
  return { now, waits };
}

/**
 * The <noscript> fallbacks the website leaves out of head markup while the site asks for consent (see
 * headCodeByConsent), each in its order, one a line, or '' for none. They wait as much as what the template holds:
 * switched off, the site loads them for a visitor without scripts.
 */
export const headCodeLeftOut = (text: string): string => splitByConsent(text).left;

function splitByConsent(text: string): { now: string; waits: string; left: string } {
  const clean = headCodeWithoutComments(text);
  const elements: HeadElement[] = [];
  if (!clean || checked(clean, () => readHead(clean, elements))) return { now: '', waits: '', left: '' };
  const now: string[] = [];
  const waits: string[] = [];
  const left: string[] = [];
  let slots = 0;
  for (const el of elements) {
    const markup = clean.slice(el.start, el.end);
    if (el.name === 'noscript' && waitsForConsent(el)) left.push(markup);
    else if (!waitsForConsent(el)) now.push(markup);
    else if (mayStyle(el)) {
      const tag = el.name.length + 1;
      now.push(`<meta name="${CONSENT_SLOT_NAME}" content="${slots}">`);
      waits.push(`${markup.slice(0, tag)} ${CONSENT_SLOT_ATTR}="${slots++}"${markup.slice(tag)}`);
    } else waits.push(markup);
  }
  return { now: now.join('\n'), waits: waits.join('\n'), left: left.join('\n') };
}

/** Reads a comment at `i`, giving the index after it. A comment HTML reads as empty would end Svelte's {@html} early. */
function readComment(src: string, i: number): number {
  const start = i + 4;
  if (src.startsWith('>', start) || src.startsWith('->', start))
    throw new Refusal('This comment closes as soon as it opens: write it as <!-- text -->.', i);
  const end = src.indexOf('-->', start);
  if (end < 0) throw new Refusal('This comment is never closed with -->.', i);
  const body = src.slice(start, end);
  if (body === '') throw new Refusal('An empty comment (<!---->) cannot be in head code: put some text in it, or remove it.', i);
  const early = body.indexOf('--!>');
  if (early >= 0) throw new Refusal('“--!>” ends a comment early.', start + early);
  return end + 3;
}

/** An element's name, read where the reader is: HTML's tag name runs to white space, "/" or ">". */
const TAG_NAME = /<([^\t\n\f\r />]*)/y;

/**
 * Reads an element at `i`: its start tag, for a script, style or frame its text and end tag, and for a <noscript> what
 * it holds and its end tag. `allowed` is the elements that may be there: the head's, or a <noscript>'s.
 */
function readElement(
  src: string,
  i: number,
  allowed = HEAD_ELEMENTS
): { end: number; name: string; raw: boolean; attrs: Map<string, string>; inner?: HeadElement[]; comments?: Array<[number, number]> } {
  const at = i;
  // HTML's tag name runs to white space, "/" or ">": "<meta.x>" is an element called "meta.x", which is no head's.
  TAG_NAME.lastIndex = i;
  const name = TAG_NAME.exec(src)![1].toLowerCase();
  if (!allowed.has(name)) throw new Refusal(allowed === HEAD_ELEMENTS ? elementRefusal(name) : noscriptRefusal(name), at);
  i += name.length + 1;
  const attrs = new Map<string, string>();
  let selfClosed = false;
  for (;;) {
    while (i < src.length && WS.test(src[i])) i++;
    if (i >= src.length) throw new Refusal(`This <${name}> tag is never closed with >.`, at);
    if (src[i] === '>') {
      i++;
      break;
    }
    if (src[i] === '/') {
      if (src[i + 1] !== '>') throw new Refusal(`A “/” in a tag can only come just before its >.`, i);
      selfClosed = true;
      i += 2;
      break;
    }
    const nameAt = i;
    while (i < src.length && !WS.test(src[i]) && !'/>='.includes(src[i])) i++;
    const attr = src.slice(nameAt, i).toLowerCase();
    if (!attr || /["'<\u0000-\u001f\u007f]/.test(attr))
      throw new Refusal(`This <${name}> tag has an attribute name it cannot have.`, nameAt);
    if (attrs.has(attr)) throw new Refusal(`This <${name}> tag names its ${attr} attribute twice.`, nameAt);
    while (i < src.length && WS.test(src[i])) i++;
    let value = '';
    if (src[i] === '=') {
      i++;
      while (i < src.length && WS.test(src[i])) i++;
      const q = src[i];
      if (q === '"' || q === "'") {
        const close = src.indexOf(q, i + 1);
        if (close < 0) throw new Refusal(`The value of ${attr} is never closed with its ${q}.`, i);
        value = src.slice(i + 1, close);
        i = close + 1;
        if (i < src.length && !WS.test(src[i]) && src[i] !== '>' && src[i] !== '/')
          throw new Refusal(`Attributes need a space between them.`, i);
      } else {
        const valueAt = i;
        while (i < src.length && !WS.test(src[i]) && src[i] !== '>') i++;
        value = src.slice(valueAt, i);
        if (!value) throw new Refusal(`${attr}= needs a value.`, valueAt);
        if (/["'<=`]/.test(value)) throw new Refusal(`The value of ${attr} needs quotes around it.`, valueAt);
      }
    }
    attrs.set(attr, value);
  }
  if (name === 'meta') {
    if (attrs.has('charset')) throw new Refusal('The website already says its character set (UTF-8).', at);
    if (attrs.has('http-equiv'))
      throw new Refusal('A <meta http-equiv> stands in for a header the host sends: set it in the host’s settings instead.', at);
    if (
      decodedAttr(attrs.get('name') ?? '')
        .trim()
        .toLowerCase() === 'viewport'
    )
      throw new Refusal('The website already sets the viewport, for its layouts at every size.', at);
  }
  if (name === 'iframe' && attrs.has('srcdoc')) throw new Refusal('A frame in a <noscript> loads its page from src, not srcdoc.', at);
  // It goes in the body (headCodeByPlace), where a tabindex could put it before the skip link.
  if (allowed === NOSCRIPT_ELEMENTS && BODY_FALLBACK.has(name) && attrs.has('tabindex'))
    throw new Refusal('A fallback in a <noscript> is never focused by keyboard: leave out its tabindex.', at);
  if (VOID.has(name)) return { end: i, name, raw: false, attrs };
  if (selfClosed) throw new Refusal(`<${name}/> does not close in HTML: write <${name}></${name}>.`, at);
  // The text of a script, style or frame ends at its first end tag, whatever it is inside, and so, where scripts run,
  // does a <noscript>'s: the website's every reader must see the same elements in it, whether scripts run or not.
  const close = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
  close.lastIndex = i;
  const m = close.exec(src);
  if (!m) throw new Refusal(`This <${name}> is never closed with </${name}>.`, at);
  // Its fallback may go in the body (headCodeByPlace), where a tabindex could put it before the skip link.
  if (name === 'noscript' && attrs.has('tabindex'))
    throw new Refusal('A <noscript> is never focused by keyboard: leave out its tabindex.', at);
  const comments: Array<[number, number]> = [];
  const inner = name === 'noscript' ? readNoscript(src.slice(0, m.index), i, comments) : undefined;
  // One that goes at the start of the body (headCodeByPlace) takes what it holds there, after the head's own styles.
  if (inner?.some((e) => BODY_FALLBACK.has(e.name)) && inner.some((e) => !BODY_FALLBACK.has(e.name)))
    throw new Refusal(
      'A <noscript> with an <img> or <iframe> goes at the start of the page’s body, so it cannot also hold <meta>, <link> or <style>: put those in a <noscript> of their own.',
      at
    );
  const body = src.slice(i, m.index);
  if (name === 'iframe' && body.trim()) throw new Refusal('A frame in a <noscript> holds nothing: write <iframe src="…"></iframe>.', i);
  // In a script, "<!--" turns on HTML's old escaping, where a "</script>" may not end it after all.
  const escaped = name === 'script' ? body.indexOf('<!--') : -1;
  if (escaped >= 0) throw new Refusal('A script cannot hold “<!--”: where a string needs it, write it as “\\u003C!--”.', i + escaped);
  i = m.index + name.length + 2;
  while (i < src.length && WS.test(src[i])) i++;
  if (src[i] !== '>') throw new Refusal(`</${name}> holds nothing but its name.`, i);
  return { end: i + 1, name, raw: name === 'script' || name === 'style', attrs, inner, comments };
}

/**
 * Reads what a <noscript> holds, from `i` to the end of `src`, which stops at its end tag: white space, comments (where
 * each is, from and to, goes in `comments`) and the elements a <noscript> may hold (NOSCRIPT_ELEMENTS), each closed
 * before the end tag.
 */
function readNoscript(src: string, i: number, comments: Array<[number, number]>): HeadElement[] {
  const inner: HeadElement[] = [];
  while (i < src.length) {
    if (WS.test(src[i])) i++;
    else if (src.startsWith('<!--', i)) {
      const end = readComment(src, i);
      comments.push([i, end]);
      i = end;
    } else if (src[i] === '<' && /[a-zA-Z]/.test(src[i + 1] ?? '')) {
      const read = readElement(src, i, NOSCRIPT_ELEMENTS);
      inner.push({ name: read.name, attrs: read.attrs, start: i, end: read.end });
      i = read.end;
    } else throw new Refusal(`Text cannot go in a <noscript> here. ${ONLY_NOSCRIPT}`, i);
  }
  return inner;
}

// ---------------------------------------------------------------------------
// Stylesheet
// ---------------------------------------------------------------------------

/** At-rules whose block holds declarations (and, in @page, its margin boxes), not rules. */
const DECLARATION_BLOCKS = new Set([
  'font-face',
  'font-feature-values',
  'page',
  'property',
  'counter-style',
  'font-palette-values',
  'view-transition',
  'position-try',
  'top-left-corner',
  'top-left',
  'top-center',
  'top-right',
  'top-right-corner',
  'bottom-left-corner',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'bottom-right-corner',
  'left-top',
  'left-middle',
  'left-bottom',
  'right-top',
  'right-middle',
  'right-bottom'
]);
const KEYFRAMES = new Set(['keyframes', '-webkit-keyframes', '-moz-keyframes', '-o-keyframes']);
/** Pseudo-classes whose argument is a selector list, checked as one (`has` takes relative selectors). */
const SELECTOR_ARGS = new Set([
  'is',
  'where',
  'not',
  'has',
  'matches',
  '-webkit-any',
  '-moz-any',
  'host',
  'host-context',
  'slotted',
  'cue'
]);

/** Why each at-rule the build moves (or loses) is left out, wherever its name appears. */
const HOISTED: Record<string, string> = {
  import:
    '@import is not supported here, even in a string or comment: add the stylesheet to the head code as <link rel="stylesheet" href="…">.',
  charset: 'The site’s CSS is UTF-8 already: leave out @charset, even in a string or comment.',
  namespace: '@namespace is not supported here, even in a string or comment: it would be lost where the build joins the site’s stylesheets.'
};

/** What a block holds: rules (a stylesheet's, or @media's at its top), a style rule's mix, declarations, or keyframes. */
type Block = 'rules' | 'mixed' | 'declarations' | 'keyframes';

/**
 * What is wrong with the site's stylesheet, or null when it is fine: rules, at-rules and declarations, each block closed,
 * each selector one a browser and the website's build both read, each `!` an `!important` at the end of its value, and
 * each `url()` an address that works from every page (https:, data:, or a path from the site's root). `@import` is not
 * kept: a stylesheet from elsewhere goes in the head code as a <link>.
 */
export function globalCssProblem(text: string): CodeProblem | null {
  return checked(text, () => {
    if (text.length > GLOBAL_CSS_MAX)
      throw new Refusal(`The site’s CSS can be at most ${GLOBAL_CSS_MAX.toLocaleString('en')} characters long.`, GLOBAL_CSS_MAX);
    const marker = text.search(VITE_MARKER);
    if (marker >= 0) throw new Refusal(VITE_MARKER_TEXT('the site’s CSS'), marker);
    // A source map comment names a map the build then reads, and stops at when it cannot.
    const map = text.search(/\/\*\s*[#@]\s*source(?:Mapping)?URL\s*=/i);
    if (map >= 0) throw new Refusal('A source map comment cannot be in the site’s CSS: remove it.', map);
    // The build moves these to the top of the joined stylesheet wherever it finds them, even in a string or comment.
    const hoisted = /@(import|charset|namespace)/i.exec(text);
    if (hoisted) throw new Refusal(HOISTED[hoisted[1].toLowerCase()], hoisted.index);
    new CssReader(text).stylesheet();
  });
}

/**
 * Svelte can compile malformed declarations which the build or the browser silently drops.
 * Use the same grammar for scoped styles and for literal style attributes. Size, imports and
 * asset addresses have their own policy in the component checker.
 */
export function componentCssProblem(text: string, inline = false): CodeProblem | null {
  return checked(text, () => new CssReader(text, 'component').items(inline ? 'declarations' : 'rules', -1));
}

// Read where the reader is (sticky), never from a copy of the rest of the text.
const AT_NAME = /@(-?[a-zA-Z_][-a-zA-Z0-9_]*)/y;
const CUSTOM_NAME = /--[-a-zA-Z0-9_\u00a0-\uffff]*/y;
const PROPERTY_NAME = /-?(?:[a-zA-Z_\u00a0-\uffff]|\\.)(?:[-a-zA-Z0-9_\u00a0-\uffff]|\\.)*/y;

class CssReader {
  i = 0;
  constructor(
    readonly src: string,
    readonly context: 'site' | 'component' = 'site'
  ) {}

  fail(message: string, at = this.i): never {
    throw new Refusal(message, at);
  }

  /** Skips white space and comments. */
  space(): void {
    const s = this.src;
    for (;;) {
      if (this.i < s.length && WS.test(s[this.i])) this.i++;
      else if (s.startsWith('/*', this.i)) {
        const end = s.indexOf('*/', this.i + 2);
        if (end < 0) this.fail('This comment is never closed with */.');
        this.i = end + 2;
      } else return;
    }
  }

  /** Index after the string that opens at `at`. */
  stringEnd(at: number): number {
    const s = this.src;
    const q = s[at];
    let j = at + 1;
    while (j < s.length) {
      const c = s[j];
      if (c === '\\') {
        if (j + 1 >= s.length) break;
        // A backslash before a line break carries the string on to the next line, CRLF being one break.
        j += s[j + 1] === '\r' && s[j + 2] === '\n' ? 3 : 2;
        continue;
      }
      if (c === q) return j + 1;
      if (c === '\n' || c === '\r' || c === '\f') this.fail('This string reaches the end of its line without its closing quote.', at);
      j++;
    }
    return this.fail('This string is never closed with its quote.', at);
  }

  /**
   * Reads from here to the first of `stops` outside strings, comments and brackets, giving where it stopped (the
   * stop's index, or the end of the text). Braces nest only while `braces` is true (a custom property's value).
   */
  scan(stops: string, braces = false): number {
    const s = this.src;
    const open: Array<[string, number]> = [];
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    let j = this.i;
    while (j < s.length) {
      const c = s[j];
      if (c === '"' || c === "'") {
        j = this.stringEnd(j);
        continue;
      }
      if (s.startsWith('/*', j)) {
        const end = s.indexOf('*/', j + 2);
        if (end < 0) this.fail('This comment is never closed with */.', j);
        j = end + 2;
        continue;
      }
      if (c === '\\') {
        j += 2;
        continue;
      }
      // An unquoted url() is one token to its ")": a quote, bracket or space inside it makes it a bad one.
      if ((c === 'u' || c === 'U') && /^url\(/i.test(s.slice(j, j + 4)) && !/[-a-zA-Z0-9_\\]/.test(s[j - 1] ?? '')) {
        let k = j + 4;
        while (k < s.length && WS.test(s[k])) k++;
        if (s[k] !== '"' && s[k] !== "'") {
          const close = s.indexOf(')', k);
          if (close < 0) this.fail('This url( is never closed with ).', j);
          if (/["'(\\]|[\t\n\f\r ]\S/.test(s.slice(k, close))) this.fail('This url() needs quotes around its address.', j);
          j = close + 1;
          continue;
        }
      }
      if (!open.length && stops.includes(c)) return j;
      if (c === '(' || c === '[' || (braces && c === '{')) {
        // The build's minifier reads brackets by recursion, natively: nested deep enough, it crashes the build.
        if (open.length >= MAX_DEPTH) this.fail(`Brackets can nest at most ${MAX_DEPTH} deep.`, j);
        open.push([pairs[c], j]);
      } else if (c === ')' || c === ']' || (braces && c === '}')) {
        const top = open.pop();
        if (!top || top[0] !== c) this.fail(`This “${c}” closes nothing.`, j);
      } else if (c === '{' || c === '}') {
        // Inside brackets, a brace is never part of a selector or a value.
        if (open.length) this.fail(`This “${open[open.length - 1][0] === ')' ? '(' : '['}” is never closed.`, open[open.length - 1][1]);
      }
      j++;
    }
    if (open.length) this.fail(`This “${s[open[open.length - 1][1]]}” is never closed.`, open[open.length - 1][1]);
    return j;
  }

  stylesheet(): void {
    this.items('rules', -1);
  }

  /** How many blocks, or selector arguments, are open around where the reader is. */
  depth = 0;

  /** Opens one more level of nesting, refusing past MAX_DEPTH, so no stylesheet runs the check out of stack. */
  deeper(at: number): void {
    if (++this.depth > MAX_DEPTH) this.fail(`Blocks and selectors can nest at most ${MAX_DEPTH} deep.`, at);
  }

  /** Reads the items of a block until its `}` (or, for the stylesheet itself, the end). */
  items(kind: Block, openAt: number): void {
    this.deeper(Math.max(openAt, 0));
    this.blockItems(kind, openAt);
    this.depth--;
  }

  private blockItems(kind: Block, openAt: number): void {
    const s = this.src;
    for (;;) {
      this.space();
      if (this.i >= s.length) {
        if (openAt >= 0) this.fail('This block is never closed with }.', openAt);
        return;
      }
      const c = s[this.i];
      if (c === '}') {
        if (openAt < 0) this.fail('This } closes nothing.');
        this.i++;
        return;
      }
      if (c === ';') {
        if (kind === 'rules' || kind === 'keyframes') this.fail('A “;” here ends nothing.');
        this.i++;
        continue;
      }
      if (c === '@') {
        this.atRule(kind);
        continue;
      }
      if (s.startsWith('<!--', this.i) || s.startsWith('-->', this.i))
        this.fail('HTML comment marks cannot be in CSS: write comments as /* … */.');
      if (kind === 'keyframes') {
        this.rule('keyframes');
        continue;
      }
      if (kind === 'rules') {
        this.rule('top');
        continue;
      }
      // A declaration or (in a style rule) a nested rule: a custom property's value can hold braces of its own.
      if (/^--/.test(s.slice(this.i, this.i + 2))) {
        this.declaration(true);
        continue;
      }
      const stop = this.scan('{;}');
      if (s[stop] === '{') {
        if (kind === 'declarations') this.fail('Only declarations go in this block.');
        this.rule('nested');
      } else this.declaration(false);
    }
  }

  /** A rule: its selectors (or keyframe offsets), then its block of declarations and nested rules. */
  rule(where: 'top' | 'nested' | 'keyframes'): void {
    const s = this.src;
    const at = this.i;
    const stop = this.scan('{;}');
    const prelude = s.slice(at, stop);
    if (s[stop] !== '{') {
      const what = prelude.trim().slice(0, 40);
      if (where === 'top' && /^[-a-zA-Z]+\s*:/.test(what))
        this.fail(`“${what}” is a declaration with no rule around it: write it inside selector { … }.`, at);
      this.fail(
        stop >= s.length ? `“${what}” needs a { block } after it.` : `“${what}” needs a { block } before this “${s[stop]}”.`,
        stop >= s.length ? at : stop
      );
    }
    if (where === 'keyframes') keyframeSelectors(this, prelude, at);
    else selectorList(this, prelude, at, where === 'nested');
    this.i = stop + 1;
    this.items(where === 'keyframes' ? 'declarations' : 'mixed', stop);
  }

  /** An at-rule, in a block of `kind`. */
  atRule(kind: Block): void {
    const s = this.src;
    const at = this.i;
    AT_NAME.lastIndex = at;
    const name = AT_NAME.exec(s)?.[1]?.toLowerCase();
    if (!name) this.fail('An at-rule needs a name after its @.');
    if (s[at + name.length + 1] === '\\') this.fail('An at-rule’s name cannot hold an escape.');
    if (name === 'import' && this.context === 'site')
      this.fail('@import is not supported here: add the stylesheet to the head code as <link rel="stylesheet" href="…">.');
    if (kind === 'keyframes') this.fail('Keyframes hold only from, to and percentages.');
    this.i = at + name.length + 1;
    const stop = this.scan('{;}');
    checkAddresses(this, scanValue(s.slice(this.i, stop)).addresses, this.i);
    if (stop >= s.length) this.fail(`@${name} needs a “;” or a { block } after it.`, at);
    if (s[stop] === '}') {
      // A statement at-rule may end its block without a semicolon, as the last item of it; the block reads the brace.
      this.i = stop;
      return;
    }
    this.i = stop + 1;
    if (s[stop] === ';') return;
    const inner: Block = KEYFRAMES.has(name)
      ? 'keyframes'
      : DECLARATION_BLOCKS.has(name) || kind === 'declarations'
        ? 'declarations'
        : kind === 'rules'
          ? 'rules'
          : 'mixed';
    this.items(inner, stop);
  }

  /** A declaration: a property, a colon and its value, up to the `;` or `}` after it. */
  declaration(custom: boolean): void {
    const s = this.src;
    const at = this.i;
    const re = custom ? CUSTOM_NAME : PROPERTY_NAME;
    re.lastIndex = at;
    const name = re.exec(s)?.[0];
    if (!name) {
      const shown = s.slice(at, this.scan(':;{}')).trim().slice(0, 40);
      this.fail(`“${shown}” is not a property name.`, at);
    }
    this.i = at + name.length;
    this.space();
    if (s[this.i] !== ':') this.fail(`“${name}” needs a colon and a value after it.`, at);
    this.i++;
    const valueAt = this.i;
    const stop = this.scan(custom ? ';}' : ';}{', custom);
    if (s[stop] === '{') this.fail(`A value cannot hold “{”: is a “;” or “}” missing before it?`, stop);
    // A colon in a value is where a semicolon went missing ("color: red background: blue"), which stops the build's
    // PostCSS; a custom property's value may hold anything.
    checkValue(this, s.slice(valueAt, stop), valueAt, custom, name);
    this.i = stop;
    if (s[stop] === ';') this.i++;
    // The block's closing brace (or the end of the text) is the block's to read.
  }
}

/** A value read once: its text with strings, comments, escapes and url() addresses blanked, and the addresses it names. */
interface ScannedValue {
  /** The value at its own length, only its own tokens left: what is left is never part of a string, comment or address. */
  masked: string;
  /** Each address the value names (a url() or an image-set() string), with where it starts. */
  addresses: Array<{ target: string; at: number; set: boolean; escaped?: boolean }>;
}

/** Reads a value as CSS tokenizes it: strings, comments and url() tokens first, so none of them hides another. */
function scanValue(value: string): ScannedValue {
  const out = value.split('');
  const addresses: ScannedValue['addresses'] = [];
  // The functions open around each point, innermost last ('' for plain parentheses).
  const fns: string[] = [];
  // A comment is white space between tokens; a string, an escape or an address is a token, though nothing of the value's own.
  const blank = (from: number, to: number, fill = 'x') => {
    for (let k = from; k < to; k++) out[k] = fill;
  };
  let j = 0;
  while (j < value.length) {
    const c = value[j];
    if (c === '\\') {
      // An escape is read once, with the rest of its name: one that names a function (\75 rl() is refused.
      let k = j;
      while (k < value.length && (IDENT_CHAR.test(value[k]) || value[k] === '\\')) k = value[k] === '\\' ? escapeEnd(value, k) : k + 1;
      if (value[k] === '(') addresses.push({ target: '', at: j, set: false, escaped: true });
      blank(j, Math.min(k, value.length));
      j = k;
      continue;
    }
    if (value.startsWith('/*', j)) {
      const end = value.indexOf('*/', j + 2);
      const to = end < 0 ? value.length : end + 2;
      blank(j, to, ' ');
      j = to;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = j + 1;
      while (k < value.length && value[k] !== c) k += value[k] === '\\' ? 2 : 1;
      const inside = fns[fns.length - 1];
      if (inside === 'url' || inside === 'image-set' || inside === '-webkit-image-set')
        addresses.push({ target: value.slice(j + 1, k), at: j, set: inside !== 'url' });
      const to = Math.min(k + 1, value.length);
      blank(j, to);
      j = to;
      continue;
    }
    const fn = /[-a-zA-Z0-9_\\]/.test(value[j - 1] ?? '') ? null : /^(-?[a-zA-Z_][-a-zA-Z0-9_]*)\(/.exec(value.slice(j, j + 64));
    if (fn) {
      const name = fn[1].toLowerCase();
      j += fn[0].length;
      if (name === 'url') {
        let k = j;
        while (k < value.length && WS.test(value[k])) k++;
        // An unquoted url() is one token to its ")", comment marks and all.
        if (value[k] !== '"' && value[k] !== "'") {
          const close = value.indexOf(')', k);
          const to = close < 0 ? value.length : close;
          addresses.push({ target: value.slice(k, to).trim(), at: j - 4, set: false });
          blank(j, to);
          j = close < 0 ? value.length : close + 1;
          continue;
        }
      }
      fns.push(name);
      continue;
    }
    if (c === '(') fns.push('');
    else if (c === ')') fns.pop();
    j++;
  }
  return { masked: out.join(''), addresses };
}

/** A value's own tokens: a colon outside parentheses (PostCSS reads one in a [line] name as a missing semicolon too), a "!" other than an !important at its end, and each address. */
function checkValue(r: CssReader, value: string, at: number, custom: boolean, name: string): void {
  const { masked, addresses } = scanValue(value);
  if (!custom) {
    const bare = masked.split('!', 1)[0].trim();
    if (r.context === 'component' && !bare) r.fail(`“${name}” needs a value after its colon.`, at);
    const literalProblem = cssLiteralProblem(name, bare);
    if (literalProblem) r.fail(literalProblem, at);
    let depth = 0;
    for (let j = 0; j < masked.length; j++) {
      const c = masked[j];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ':' && depth <= 0) r.fail('A value cannot hold “:” here: is a “;” missing before it?', at + j);
    }
  }
  const bang = masked.indexOf('!');
  if (bang >= 0 && !/^\s*important\s*$/i.test(masked.slice(bang + 1)))
    r.fail('A “!” in a value can only be the !important at its end.', at + bang);
  checkAddresses(r, addresses, at);
}

/** Each address points somewhere every page can load it from. */
function checkAddresses(r: CssReader, addresses: ScannedValue['addresses'], at: number): void {
  if (r.context === 'component') return;
  for (const a of addresses)
    if (a.escaped) r.fail('A function’s name cannot hold an escape.', at + a.at);
    else if (!usableUrl(a.target))
      r.fail(
        a.set ? `“${a.target.slice(0, 60)}” in image-set() ${urlNeeds(a.target)}` : `url(${a.target.slice(0, 60)}) ${urlNeeds(a.target)}`,
        at + a.at
      );
}

/** What an address the website cannot use needs instead: an http:// one only its https://, any other a usable form. */
const urlNeeds = (target: string) => (/^http:\/\//i.test(target.trim()) ? URL_NEEDS_HTTPS : URL_NEEDS);
const URL_NEEDS =
  'needs a full https:// address, a data: URL or a path from the site’s root (/…): a relative path would break from pages at other addresses.';
const URL_NEEDS_HTTPS = 'needs an https:// address: browsers block or upgrade http:// files on a website served over https://.';

const usableUrl = (target: string) => /^(https:\/\/[^/\\\s?#:@]|data:|\/|#)/i.test(target.trim()) && !/[\\]/.test(target);

/** The offsets a @keyframes rule names: from, to, or percentages. */
function keyframeSelectors(r: CssReader, prelude: string, at: number): void {
  for (const part of splitList(r, prelude, at)) {
    const offset = part.text.replace(/\/\*[\s\S]*?\*\//g, ' ').trim();
    if (!/^(from|to|(?:(?:entry|exit|cover|contain|entry-crossing|exit-crossing)\s+)?[+]?(\d+(\.\d+)?|\.\d+)%)$/i.test(offset))
      r.fail(`“${offset.slice(0, 40)}” is not a keyframe: use from, to or a percentage.`, part.at);
  }
}

/** The comma-separated parts of a list outside brackets and strings, each with where it starts. */
function splitList(r: CssReader, text: string, at: number): Array<{ text: string; at: number }> {
  const parts: Array<{ text: string; at: number }> = [];
  let depth = 0;
  let from = 0;
  for (let j = 0; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '"' || c === "'") {
      let k = j + 1;
      while (k < text.length && text[k] !== c) k += text[k] === '\\' ? 2 : 1;
      j = k;
      continue;
    }
    if (text.startsWith('/*', j)) {
      const end = text.indexOf('*/', j + 2);
      j = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push({ text: text.slice(from, j), at: at + from });
      from = j + 1;
    }
  }
  parts.push({ text: text.slice(from), at: at + from });
  for (const p of parts) if (!p.text.replace(/\/\*[\s\S]*?\*\//g, '').trim()) r.fail('A selector list has an empty selector in it.', p.at);
  return parts;
}

const IDENT_START = /[a-zA-Z_\u00a0-\uffff]/;
const IDENT_CHAR = /[-a-zA-Z0-9_\u00a0-\uffff]/;

/**
 * A selector list, as the website's build reads it: each selector a series of compound selectors (types, `*`, `&`,
 * classes, IDs, attributes and pseudo-classes) with combinators between them. Only a nested rule's selector (or one in
 * :has()) may start with a combinator; none may end with one or put two together.
 */
function selectorList(r: CssReader, text: string, at: number, relative: boolean): void {
  for (const part of splitList(r, text, at)) selector(r, part.text, part.at, relative);
}

function selector(r: CssReader, text: string, at: number, relative: boolean): void {
  let j = 0;
  // What came last: nothing yet, a compound selector, or a combinator.
  let last: 'start' | 'compound' | 'combinator' = 'start';
  const fail = (message: string, k = j): never => r.fail(message, at + k);
  const ident = (k: number): number => identEnd(text, k);
  /** Index after the bracket that opens at `k`, closing at its match. */
  const closing = (k: number): number => {
    const open = text[k];
    const shut = open === '(' ? ')' : ']';
    let depth = 0;
    for (let e = k; e < text.length; e++) {
      const c = text[e];
      if (c === '\\') {
        e++;
        continue;
      }
      if (c === '"' || c === "'") {
        let q = e + 1;
        while (q < text.length && text[q] !== c) q += text[q] === '\\' ? 2 : 1;
        e = q;
        continue;
      }
      if (text.startsWith('/*', e)) {
        const end = text.indexOf('*/', e + 2);
        e = end < 0 ? text.length : end + 1;
        continue;
      }
      if (c === open) depth++;
      else if (c === shut && --depth === 0) return e + 1;
    }
    return fail(`This “${open}” is never closed.`, k);
  };
  while (j < text.length) {
    const c = text[j];
    if (WS.test(c) || text.startsWith('/*', j)) {
      if (text.startsWith('/*', j)) {
        const end = text.indexOf('*/', j + 2);
        j = end < 0 ? text.length : end + 2;
      } else j++;
      // White space between compound selectors is the descendant combinator, read once the next one starts.
      continue;
    }
    if (c === '>' || c === '+' || c === '~') {
      if (last === 'combinator') fail(`“${c}” follows another combinator.`);
      if (last === 'start' && !relative) fail(`A selector cannot start with “${c}”.`);
      last = 'combinator';
      j++;
      continue;
    }
    // A compound selector: its parts follow one another with no space between them.
    let k = j;
    let parts = 0;
    for (;;) {
      const d = text[k];
      if (d === undefined || WS.test(d) || d === '>' || d === '+' || d === '~' || text.startsWith('/*', k)) break;
      if (d === '|') fail('Namespaced selectors are not supported here.', k);
      if (d === '*' || d === '&') k++;
      else if (d === '.' || d === '#') {
        const e = d === '#' ? hashEnd(text, k + 1) : ident(k + 1);
        if (e === k + 1) fail(`“${d}” needs a name after it.`, k);
        k = e;
      } else if (d === '[') {
        attribute(r, text.slice(k + 1, closing(k) - 1), at + k + 1);
        k = closing(k);
      } else if (d === ':') {
        const colons = text[k + 1] === ':' ? 2 : 1;
        const e = ident(k + colons);
        if (e === k + colons) fail('A pseudo-class needs a name after its colon.', k);
        const name = text.slice(k + colons, e).toLowerCase();
        k = e;
        if (text[k] === '(') {
          const end = closing(k);
          const arg = text.slice(k + 1, end - 1);
          if (colons === 1 && SELECTOR_ARGS.has(name)) {
            if (!arg.trim()) fail(`:${name}() needs a selector in it.`, k);
            r.deeper(at + k);
            selectorList(r, arg, at + k + 1, name === 'has');
            r.depth--;
          }
          k = end;
        }
      } else if (IDENT_START.test(d) || d === '\\' || d === '-') {
        const e = ident(k);
        if (e === k) fail(`“${d}” cannot be in a selector.`, k);
        if (parts) fail('A type selector comes first in a compound selector.', k);
        k = e;
      } else fail(`“${d}” cannot be in a selector.`, k);
      parts++;
    }
    j = k;
    last = 'compound';
  }
  if (last === 'combinator') fail('A selector cannot end with a combinator.', text.trimEnd().length - 1);
  if (last === 'start') fail('A selector list has an empty selector in it.', 0);
}

/** Index after an ID selector's name, which may start with a digit as a hash token can. */
function hashEnd(text: string, k: number): number {
  let e = k;
  while (e < text.length && (IDENT_CHAR.test(text[e]) || text[e] === '\\')) e = text[e] === '\\' ? escapeEnd(text, e) : e + 1;
  return e;
}

/**
 * Index after the escape that starts with the backslash at `k`: up to six hex digits and the one white space that may
 * end them (".\\31 2-col" is the class "12-col"), else the one character after it.
 */
function escapeEnd(text: string, k: number): number {
  const hex = /^[0-9a-fA-F]{1,6}/.exec(text.slice(k + 1, k + 7));
  if (!hex) return k + 2;
  const e = k + 1 + hex[0].length;
  if (text[e] === '\r' && text[e + 1] === '\n') return e + 2;
  return WS.test(text[e] ?? '') ? e + 1 : e;
}

/** Index after the CSS name that starts at `k` (escapes and all), or `k` when none starts there. */
function identEnd(text: string, k: number): number {
  let e = k;
  if (text[e] === '-') e++;
  if (text[e] === '-') e++;
  if (!(
    IDENT_START.test(text[e] ?? '') ||
    (text[e] === '\\' && !/[\n\r\f]/.test(text[e + 1] ?? '\n')) ||
    (e > k + 1 && IDENT_CHAR.test(text[e] ?? ''))
  ))
    return k;
  while (e < text.length && (IDENT_CHAR.test(text[e]) || (text[e] === '\\' && !/[\n\r\f]/.test(text[e + 1] ?? '\n'))))
    e = text[e] === '\\' ? escapeEnd(text, e) : e + 1;
  return e;
}

/**
 * An attribute selector's inside: a name (with any namespace or *|), then optionally an operator and a value (a
 * string, a name or a number), then optionally i or s. Read token by token, so no input takes long to refuse.
 */
function attribute(r: CssReader, inner: string, at: number): void {
  const fail = (): never => r.fail('This attribute selector is not one a browser reads: [name], [name="value"] or [name="value" i].', at);
  const space = (k: number) => {
    while (k < inner.length && WS.test(inner[k])) k++;
    return k;
  };
  let k = space(0);
  const prefix = inner[k] === '*' ? k + 1 : identEnd(inner, k);
  if (inner[prefix] === '|' && inner[prefix + 1] !== '=') k = prefix + 1;
  const name = identEnd(inner, k);
  if (name === k) fail();
  k = space(name);
  if (k < inner.length) {
    const op = /^[~|^$*]?=/.exec(inner.slice(k, k + 2));
    if (!op) fail();
    k = space(k + op![0].length);
    const q = inner[k];
    if (q === '"' || q === "'") {
      let e = k + 1;
      while (e < inner.length && inner[e] !== q) {
        if (inner[e] === '\\') e += inner[e + 1] === '\r' && inner[e + 2] === '\n' ? 3 : 2;
        else if (/[\n\r\f]/.test(inner[e])) fail();
        else e++;
      }
      if (e >= inner.length) fail();
      k = e + 1;
    } else {
      const e = identEnd(inner, k);
      k = e > k ? e : (/^-?\d[-a-zA-Z0-9_]*/.exec(inner.slice(k))?.[0].length ?? fail()) + k;
    }
    k = space(k);
    if (/[iIsS]/.test(inner[k] ?? '') && (k + 1 === inner.length || WS.test(inner[k + 1]))) k = space(k + 1);
    if (k < inner.length) fail();
  }
}

// ---------------------------------------------------------------------------
// The stored values, as the website reads them
// ---------------------------------------------------------------------------

/** Whether a stored piece of code says anything: text with more than white space in it. */
export const hasCode = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** The site's head markup as the website writes it: none when it is missing, not text, or no longer passes its check. */
export function siteHeadCode(site: Pick<SiteDoc, 'headCode'>): string {
  const v = site.headCode;
  return hasCode(v) && !headCodeProblem(v) ? v : '';
}

/** The site's stylesheet as the website writes it: none when it is missing, not text, or no longer passes its check. */
export function siteGlobalCss(site: Pick<SiteDoc, 'globalCss'>): string {
  const v = site.globalCss;
  return hasCode(v) && !globalCssProblem(v) ? v : '';
}
