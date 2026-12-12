/**
 * Embedded content a page can show from another site: a booking calendar, an audio player, a newsletter form. The
 * author pastes the content's HTTPS address, or the embed code a service gives (one <iframe>), from which only the
 * address is read: no other markup or script of the paste reaches the site. The frame is sandboxed, and by default a
 * visitor's browser loads it only when the visitor presses Show. The editor reads addresses here; the exported site
 * runs its own copy of this reader (embedJs in src/generator/embed.ts), which tests keep in step with this one.
 *
 * A third-party widget (#5511) is the other kind of paste: the markup a booking calendar, a review badge or a
 * newsletter form mounts itself into, with the HTTPS scripts that do it (parseWidget). Only the markup and script
 * attributes listed here pass, never a script of the paste's own or an attribute that runs one, and the site builds
 * what passed itself rather than writing the paste into the page. Its scripts run on the published site alone, after
 * the visitor's consent where the site asks for it, and only for snippets the author placed (engine/widgets.ts).
 */
import { isBinding, type ComponentDefinition } from './types';

/** Embedded content, as its address names it. */
export interface EmbedSource {
  /** The frame's address, as the URL parser writes it; for a widget, its first script's. */
  src: string;
  /** The site it loads from, as a person reads it ("cal.com"); for a widget, its first script's. */
  host: string;
  /** A third-party widget's markup and scripts, for a widget snippet; absent for framed content. */
  widget?: EmbedWidget;
}

/** One piece of a widget's markup: an element with its checked attributes, or text. */
export type WidgetNode = { tag: string; attrs: Array<[string, string]>; children: WidgetNode[] } | { text: string };

/** One of a widget's scripts: its HTTPS address and its other checked attributes, in the order the paste gives them. */
export interface WidgetScript {
  src: string;
  attrs: Array<[string, string]>;
}

/** A third-party widget, as parseWidget reads it from a paste. */
export interface EmbedWidget {
  /** The markup its scripts mount into, outermost first. */
  nodes: WidgetNode[];
  /** Its scripts, in order. */
  scripts: WidgetScript[];
  /** The sites it loads from as it shows (its scripts', then its pictures'), as a person reads them, in order and once each. */
  hosts: string[];
}

/** What an author's embed address amounts to. */
export type EmbedCheck = { status: 'empty' } | { status: 'unsupported'; message: string } | { status: 'ok'; source: EmbedSource };

/** How long a paste can be: embed code is longer than the address it carries. */
export const MAX_EMBED_PASTE = 4096;
const MAX_URL = 2048;
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A website's name: dot-separated labels of letters, digits and hyphens (an internationalised one as the URL parser writes it). */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/i;
/** One opening tag's attributes, quoted values kept whole so a `>` inside one does not end the tag. */
const IFRAME_OPEN = /^<iframe(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/i;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/g;
const ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  sol: '/',
  colon: ':',
  quest: '?',
  equals: '=',
  num: '#',
  percnt: '%',
  plus: '+',
  comma: ',',
  period: '.',
  semi: ';',
  excl: '!',
  lpar: '(',
  rpar: ')',
  lowbar: '_'
};

/** The frame shapes an author can choose, as CSS aspect ratios; `fixed` is a height of its own. */
export const EMBED_SIZES: Record<string, string | null> = { '16:9': '16 / 9', '4:3': '4 / 3', '1:1': '1 / 1', fixed: null };
export const EMBED_HEIGHT = { min: 100, max: 1600, default: 480 };

/**
 * What a sandboxed embed may do: run its own script with its own site's storage (schedulers and players need both),
 * send its forms, and open a window (a booking's confirmation, a payment) that is not sandboxed itself. It can never
 * reach the page around it.
 */
export const EMBED_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox';
/**
 * The same, for content served from the page's own site: its script runs without the site's origin, since with it
 * the frame could reach into the page around it.
 */
export const EMBED_SANDBOX_OWN_SITE = 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';
/** Whitespace and the invisible characters a title can hold without saying anything. */
export const BLANK_TITLE = /[\s\u200b-\u200d\u2060\ufeff]+/g;
export const EMBED_ALLOW = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';

/** An attribute value with its character references read once. */
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
  });
}

/** The address a paste carries: the paste itself, or the src of the one <iframe> in embed code. */
function pastedAddress(raw: string): { url: string } | { error: string } {
  const s = raw.trim();
  if (!s.startsWith('<')) return { url: s };
  const open = IFRAME_OPEN.exec(s);
  if (!open || /<script\b/i.test(s) || (s.match(/<iframe(?=[\s/>])/gi) ?? []).length > 1)
    return { error: 'This embed code isn’t a single <iframe>. Paste the address of the content, or embed code with one <iframe> in it.' };
  let src: string | undefined;
  for (const m of open[1].matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    if (name === 'srcdoc')
      return { error: 'This embed code writes its content into the page itself. Paste the address of the content instead.' };
    if (name !== 'src') continue;
    if (src !== undefined) return { error: 'This embed code names more than one address.' };
    src = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return src?.trim() ? { url: src.trim() } : { error: 'This embed code has no address in it.' };
}

/** Whether a paste names content an embed can show, and if not, why not. */
export function checkEmbedUrl(raw: unknown): EmbedCheck {
  if (typeof raw !== 'string' || !raw.trim()) return { status: 'empty' };
  if (raw.length > MAX_EMBED_PASTE) return { status: 'unsupported', message: `This is longer than ${MAX_EMBED_PASTE} characters.` };
  // Code with a script in it is a widget, or nothing an embed can show.
  if (isWidgetPaste(raw)) {
    const read = parseWidget(raw);
    if ('error' in read) return { status: 'unsupported', message: read.error };
    const [first] = read.widget.scripts;
    return { status: 'ok', source: { src: first.src, host: read.widget.hosts[0], widget: read.widget } };
  }
  const pasted = pastedAddress(raw);
  if ('error' in pasted) return { status: 'unsupported', message: pasted.error };
  let s = pasted.url;
  if (s.length > MAX_URL || CONTROL.test(s) || /[\s\\]/.test(s)) return { status: 'unsupported', message: 'This isn’t a web address.' };
  // A path on whatever site the code came from names no site of its own.
  if (/^[/.]/.test(s) && !s.startsWith('//'))
    return {
      status: 'unsupported',
      message: 'This is a path on another site, not a full web address. Paste the address that starts with https://.'
    };
  // Addresses are often pasted without their scheme: "cal.com/…".
  if (s.startsWith('//')) s = 'https:' + s;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { status: 'unsupported', message: 'This isn’t a web address.' };
  }
  if (u.protocol !== 'https:')
    return { status: 'unsupported', message: 'Embedded content must load over a secure connection: its address starts with https://.' };
  if (u.username || u.password || u.port || !HOSTNAME.test(u.hostname) || /^[\d.]+$/.test(u.hostname))
    return { status: 'unsupported', message: 'This isn’t the address of a website.' };
  const src = spotifyEmbed(u);
  if (src === null)
    return {
      status: 'unsupported',
      message:
        'Spotify only shows its content in other sites through its embed code. On Spotify, choose Share, then Embed, and paste the code it gives.'
    };
  return { status: 'ok', source: { src, host: u.hostname.replace(/^www\./, '') } };
}

/** Whether a paste is code with a script in it, which only a widget can be. */
export const isWidgetPaste = (raw: unknown): raw is string =>
  typeof raw === 'string' && raw.trim().startsWith('<') && /<script\b/i.test(raw);

/** The most a widget may hold: scripts, elements, and elements inside one another. */
export const WIDGET_LIMITS = { scripts: 4, elements: 64, depth: 8 };
/** The elements a widget's markup may have: containers, text, links and pictures. */
const WIDGET_TAGS = new Set(['div', 'span', 'p', 'a', 'img', 'blockquote', 'br', 'strong', 'em', 'b', 'i', 'small']);
const WIDGET_VOID = new Set(['img', 'br']);
/** Attributes any element of a widget may have, beside aria-* and data-*. */
const WIDGET_ATTRS = new Set(['id', 'class', 'title', 'role', 'lang', 'dir', 'style']);
/** And those of one element alone; an address in them must be an HTTPS one. */
const WIDGET_OWN_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'target', 'rel']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading']),
  blockquote: new Set(['cite'])
};
const WIDGET_ADDRESS_ATTRS = new Set(['href', 'src', 'cite']);
/** What a widget's script may say of itself beside its address. */
const SCRIPT_ATTRS = new Set(['src', 'async', 'defer', 'type', 'charset', 'crossorigin', 'id', 'integrity', 'referrerpolicy']);
const SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module']);
const REFERRER_POLICIES = new Set([
  'no-referrer',
  'no-referrer-when-downgrade',
  'origin',
  'origin-when-cross-origin',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url'
]);
const INTEGRITY = /^(?:sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}\s*)+$/;
/** The sizes a widget's container may set itself: the widgets that size themselves read them. */
const WIDGET_STYLE_PROPS = new Set(['width', 'min-width', 'max-width', 'height', 'min-height', 'max-height']);
const WIDGET_STYLE_VALUE = /^(?:\d{1,5}(?:\.\d{1,3})?(?:px|%|em|rem|vh|vw)?|auto)$/i;
/** A value that would run script or load something of its own if a widget's code took it for an address. */
const SCRIPT_SCHEME = /^(?:javascript|vbscript|data):/i;
/** A setting that is an address but not an HTTPS one: plain http, or one that takes the page's own scheme. */
const INSECURE_ADDRESS = /^(?:http:|\/\/)/i;
/** A tag that closes as it opens (`<br />`): its last `/` stands apart from any value, which can end in one itself. */
const SELF_CLOSING = /(?:^|[\s"'])\/\s*$/;
/** An attribute's name as a widget may write one: a letter, then letters, digits, hyphens, dots and underscores. */
const ATTRIBUTE_NAME = /^[a-z][a-z0-9._-]*$/;
/** The page's own element its skip link goes to, which a widget's id must never take. */
const PAGE_IDS = new Set(['main']);
const TAG_OPEN = /^<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/;
const TAG_CLOSE = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/;

/** An HTTPS address a widget names, as the URL parser writes it, or null for anything else. */
function widgetAddress(value: string): string | null {
  const v = value.trim();
  if (!/^https:\/\//i.test(v) || v.length > MAX_URL || CONTROL.test(v) || /[\s\\]/.test(v)) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !HOSTNAME.test(u.hostname) || /^[\d.]+$/.test(u.hostname))
    return null;
  return u.href;
}

/** Whether an id is one the page keeps for itself: SiteOrigin Builder's own, or the element its skip link goes to. */
const keptId = (value: string): boolean => /^so-/i.test(value.trim()) || PAGE_IDS.has(value.trim().toLowerCase());

/** A tag's attributes, each read once, or why they can't be: a repeated one, or text that is none. */
function widgetAttributes(raw: string, tag: string): Array<[string, string]> | string {
  const out: Array<[string, string]> = [];
  const body = SELF_CLOSING.test(raw) ? raw.replace(/\/\s*$/, '') : raw;
  // What lies between the attributes read: anything but space there is text no attribute holds.
  let gaps = '';
  let at = 0;
  for (const m of body.matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    // Each attribute stands apart from the one before it, as browsers read them.
    if (m.index === at || !ATTRIBUTE_NAME.test(name)) return `The <${tag}> in this code has attributes that can’t be read.`;
    if (out.some(([n]) => n === name)) return `The <${tag}> in this code has its ${name} attribute twice.`;
    out.push([name, decode(m[2] ?? m[3] ?? m[4] ?? '')]);
    gaps += body.slice(at, m.index);
    at = m.index + m[0].length;
  }
  gaps += body.slice(at);
  return gaps.trim() ? `The <${tag}> in this code has attributes that can’t be read.` : out;
}

/** The checked value of one attribute of a widget's markup, or why it is refused. */
function widgetAttribute(tag: string, name: string, value: string): { value: string } | { error: string } {
  if (/^on/.test(name)) return { error: `The <${tag}> in this code has an ${name} attribute, which runs script. Widgets can’t have one.` };
  if (name.startsWith('data-so-') || (name === 'id' && keptId(value)))
    return {
      error: `The <${tag}> in this code uses ${name === 'id' ? `the id ${value.trim()}` : name}, which SiteOrigin Builder keeps for itself.`
    };
  const own = WIDGET_OWN_ATTRS[tag];
  if (!WIDGET_ATTRS.has(name) && !name.startsWith('aria-') && !name.startsWith('data-') && !own?.has(name))
    return { error: `The <${tag}> in this code has a ${name} attribute, which widgets can’t have.` };
  if (/^data-/.test(name) || name.startsWith('aria-')) {
    const bare = value.replace(/[\s\u0000-\u001f]+/g, '');
    if (SCRIPT_SCHEME.test(bare))
      return { error: `The ${name} of the <${tag}> in this code is a script or data address. Widgets can’t have one.` };
    // A setting that is an address (a scheduler's page, say) is an HTTPS one, as the widget's own addresses are.
    if (name.startsWith('data-') && INSECURE_ADDRESS.test(bare))
      return { error: `The ${name} of the <${tag}> in this code is an address that doesn’t start with https://.` };
    return { value };
  }
  if (WIDGET_ADDRESS_ATTRS.has(name)) {
    const href = widgetAddress(value);
    return href ? { value: href } : { error: `The ${name} of the <${tag}> in this code isn’t an address that starts with https://.` };
  }
  if (name === 'style') {
    const parts = value
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean);
    const style: string[] = [];
    for (const d of parts) {
      const at = d.indexOf(':');
      const prop = d.slice(0, at).trim().toLowerCase();
      const v = d.slice(at + 1).trim();
      if (at < 1 || !WIDGET_STYLE_PROPS.has(prop) || !WIDGET_STYLE_VALUE.test(v))
        return { error: `The style of the <${tag}> in this code sets more than its size. Widgets may set only their width and height.` };
      style.push(`${prop}: ${v}`);
    }
    return { value: style.join('; ') };
  }
  if (name === 'target' && !/^_(?:blank|self)$/i.test(value))
    return { error: `The <${tag}> in this code opens its link in a window widgets can’t name.` };
  // A link never hands the page it opens a way back to this one.
  if (name === 'rel')
    return {
      value: value
        .split(/\s+/)
        .filter((r) => r && r.toLowerCase() !== 'opener')
        .join(' ')
    };
  if ((name === 'width' || name === 'height') && !/^\d{1,5}$/.test(value.trim()))
    return { error: `The ${name} of the <${tag}> in this code isn’t a number of pixels.` };
  return { value };
}

/** A widget's script, checked: its address and the attributes it may have. */
function widgetScript(attrs: Array<[string, string]>): WidgetScript | string {
  let src: string | null = null;
  const out: Array<[string, string]> = [];
  for (const [name, value] of attrs) {
    if (/^on/.test(name)) return `A <script> in this code has an ${name} attribute, which runs script of its own. Widgets can’t have one.`;
    if (!SCRIPT_ATTRS.has(name) && !name.startsWith('data-'))
      return `A <script> in this code has a ${name} attribute, which widgets’ scripts can’t have.`;
    if (name.startsWith('data-so-') || (name === 'id' && keptId(value)))
      return `A <script> in this code uses ${name === 'id' ? `the id ${value.trim()}` : name}, which SiteOrigin Builder keeps for itself.`;
    if (name === 'src') {
      src = widgetAddress(value);
      if (!src) return 'A <script> in this code loads from an address that doesn’t start with https://.';
      continue;
    }
    const v = value.trim();
    if ((name === 'async' || name === 'defer') && v && v.toLowerCase() !== name)
      return `A <script> in this code gives ${name} a value of its own.`;
    if (name === 'type' && !SCRIPT_TYPES.has(v.toLowerCase())) return 'A <script> in this code isn’t JavaScript.';
    if (name === 'charset' && v.toLowerCase() !== 'utf-8') return 'A <script> in this code is in a character set other than UTF-8.';
    if (name === 'crossorigin' && v && v.toLowerCase() !== 'anonymous')
      return 'A <script> in this code asks to send the visitor’s sign-in to its site.';
    if (name === 'integrity' && !INTEGRITY.test(v)) return 'A <script> in this code has an integrity value that isn’t a hash.';
    if (name === 'referrerpolicy' && !REFERRER_POLICIES.has(v.toLowerCase()))
      return 'A <script> in this code has a referrer policy browsers don’t know.';
    if (name.startsWith('data-') && SCRIPT_SCHEME.test(v.replace(/[\s\u0000-\u001f]+/g, '')))
      return `The ${name} of a <script> in this code is a script or data address. Widgets can’t have one.`;
    if (name.startsWith('data-') && INSECURE_ADDRESS.test(v.replace(/[\s\u0000-\u001f]+/g, '')))
      return `The ${name} of a <script> in this code is an address that doesn’t start with https://.`;
    out.push([name, name === 'type' || name === 'charset' || name === 'crossorigin' ? v.toLowerCase() : value]);
  }
  return src ? { src, attrs: out } : 'A <script> in this code has no address: widgets load their scripts from their own site.';
}

/**
 * A third-party widget a paste holds: the markup its scripts mount into (WIDGET_TAGS, with the attributes
 * widgetAttribute allows) and one or more external HTTPS scripts at its top level, each with nothing written inside
 * it. Anything else is refused with what is wrong: a script of the paste's own, an attribute that runs one, an address
 * that isn't HTTPS, another element (a frame, a form, a style), or more than WIDGET_LIMITS allows.
 */
export function parseWidget(raw: string): { widget: EmbedWidget } | { error: string } {
  const s = raw.trim();
  const root: WidgetNode[] = [];
  const scripts: WidgetScript[] = [];
  const open: Array<{ tag: string; children: WidgetNode[] }> = [];
  let elements = 0;
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const parent = open.length ? open[open.length - 1].children : root;
    if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->', 4);
      if (end < 0) return { error: 'This code has a comment that never ends.' };
      i += end + 3;
      continue;
    }
    if (!rest.startsWith('<')) {
      const end = rest.indexOf('<');
      const text = end < 0 ? rest : rest.slice(0, end);
      i += text.length;
      if (!text.trim()) continue;
      if (!open.length) return { error: 'This code has text outside its elements. Paste the code the service gives, as it gives it.' };
      parent.push({ text: decode(text) });
      continue;
    }
    const close = TAG_CLOSE.exec(rest);
    if (close) {
      const tag = close[1].toLowerCase();
      if (open[open.length - 1]?.tag !== tag) return { error: `This code closes a <${tag}> it never opened.` };
      open.pop();
      i += close[0].length;
      continue;
    }
    const m = TAG_OPEN.exec(rest);
    if (!m) return { error: 'This code has a < that starts no element.' };
    const tag = m[1].toLowerCase();
    const attrs = widgetAttributes(m[2], tag);
    if (typeof attrs === 'string') return { error: attrs };
    i += m[0].length;
    if (tag === 'script') {
      if (open.length) return { error: 'A <script> in this code is inside another element. Widgets’ scripts stand on their own.' };
      const end = s.slice(i).search(/<\/script\s*>/i);
      if (end < 0) return { error: 'A <script> in this code never ends.' };
      if (s.slice(i, i + end).trim())
        return { error: 'A <script> in this code has script written inside it. Only scripts loaded from an https:// address can run.' };
      i += end + (/<\/script\s*>/i.exec(s.slice(i + end))?.[0].length ?? 0);
      const script = widgetScript(attrs);
      if (typeof script === 'string') return { error: script };
      scripts.push(script);
      if (scripts.length > WIDGET_LIMITS.scripts) return { error: `This code loads more than ${WIDGET_LIMITS.scripts} scripts.` };
      continue;
    }
    if (!WIDGET_TAGS.has(tag))
      return { error: `This code has a <${tag}>, which widgets can’t have. They may have only containers, text, links and pictures.` };
    const checked: Array<[string, string]> = [];
    for (const [name, value] of attrs) {
      const a = widgetAttribute(tag, name, value);
      if ('error' in a) return a;
      checked.push([name, a.value]);
    }
    const node = { tag, attrs: checked, children: [] as WidgetNode[] };
    parent.push(node);
    if (++elements > WIDGET_LIMITS.elements) return { error: `This code has more than ${WIDGET_LIMITS.elements} elements.` };
    if (WIDGET_VOID.has(tag)) continue;
    if (SELF_CLOSING.test(m[2])) return { error: `This code closes a <${tag}> as it opens it, which browsers don’t do.` };
    open.push(node);
    if (open.length > WIDGET_LIMITS.depth) return { error: `This code has elements more than ${WIDGET_LIMITS.depth} deep.` };
  }
  if (open.length) return { error: `This code never closes its <${open[open.length - 1].tag}>.` };
  if (!scripts.length) return { error: 'This code has no script that loads from an https:// address.' };
  if (!root.some((n) => 'tag' in n))
    return { error: 'This code has scripts but nothing for them to show in. Paste the whole code the service gives, with its <div>.' };
  // The sites it loads from as it shows: its scripts', then its pictures'.
  const pictures: string[] = [];
  const walk = (nodes: WidgetNode[]): void => {
    for (const n of nodes)
      if ('tag' in n) {
        if (n.tag === 'img') for (const [k, v] of n.attrs) if (k === 'src') pictures.push(v);
        walk(n.children);
      }
  };
  walk(root);
  const hosts = [...new Set([...scripts.map((x) => x.src), ...pictures].map((u) => new URL(u).hostname.replace(/^www\./, '')))];
  return { widget: { nodes: root, scripts, hosts } };
}

/** A Spotify page of one track, album, playlist, episode or show, maybe for one language (/intl-de/track/…). */
const SPOTIFY_PAGE = /^\/(?:intl-[a-z]+(?:-[a-z]+)?\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)\/?$/i;
/** Spotify's own players, as its embed code names them. */
const SPOTIFY_PLAYER = /^\/(?:embed\/(?:track|album|playlist|episode|show|artist)|embed-podcast\/(?:episode|show))\/[A-Za-z0-9]+\/?$/;

/**
 * The frame address for a Spotify address: Spotify lets other sites frame only its players, so a track, album,
 * playlist, episode or show page becomes its player, and any other page of open.spotify.com is null. Another site's
 * address stays as it is. The site’s copy (embedJs) reads Spotify the same way.
 */
function spotifyEmbed(u: URL): string | null {
  if (u.hostname !== 'open.spotify.com' || SPOTIFY_PLAYER.test(u.pathname)) return u.href;
  const page = SPOTIFY_PAGE.exec(u.pathname);
  return page ? `https://open.spotify.com/embed/${page[1].toLowerCase()}/${page[2]}` : null;
}

/** The content a paste names, or null for anything an embed cannot show. */
export function parseEmbedUrl(raw: unknown): EmbedSource | null {
  const check = checkEmbedUrl(raw);
  return check.status === 'ok' ? check.source : null;
}

/**
 * The frame's size as the placement chose it: its aspect ratio, or for `fixed` its height in pixels within the allowed
 * range. Custom properties, which a spacer inside the frame reads, so a height or shape set on the frame itself wins.
 */
export function embedFrameStyle(size: unknown, height: unknown): string {
  const ratio = typeof size === 'string' && Object.hasOwn(EMBED_SIZES, size) ? EMBED_SIZES[size] : EMBED_SIZES['16:9'];
  if (ratio) return `--so-embed-ratio: ${ratio}`;
  const n = typeof height === 'number' && Number.isFinite(height) ? Math.round(height) : EMBED_HEIGHT.default;
  return `--so-embed-height: ${Math.min(EMBED_HEIGHT.max, Math.max(EMBED_HEIGHT.min, n))}px`;
}

/** What the inspector says at an embed's fields: an error replaces the field's description, a hint adds to what it says. */
export type EmbedFieldNotes = Partial<Record<'url' | 'title', { hint?: string; error?: string }>>;

/** Sites named in a sentence: "a.com", "a.com and b.com", "a.com, b.com and c.com". */
export const listHosts = (hosts: readonly string[]): string =>
  hosts.length < 2 ? (hosts[0] ?? '') : `${hosts.slice(0, -1).join(', ')} and ${hosts[hosts.length - 1]}`;

/** The inspector's word on an embed: whether its address is content it can show, where it loads from, and its title. */
export function embedFieldNotes(props: Record<string, unknown>): EmbedFieldNotes {
  const check = checkEmbedUrl(props.url);
  if (check.status === 'empty') return {};
  if (check.status === 'unsupported') return { url: { error: `${check.message} Visitors see nothing here until then.` } };
  const host = check.source.host;
  const when = props.clickToLoad === false ? 'as the page opens' : 'only when they press Show';
  const widget = check.source.widget;
  const notes: EmbedFieldNotes = {
    url: {
      hint: widget
        ? `A widget that loads from ${listHosts(widget.hosts)}. Visitors’ browsers run them ${when}, once visitors accept if your site asks for their consent. The editor never runs them: see the widget on your published site.`
        : `Content from ${host}. Visitors’ browsers load it from ${host} ${when}. The editor never loads it: see it on your published site.`
    }
  };
  if (typeof props.title !== 'string' || !props.title.replace(BLANK_TITLE, ''))
    notes.title = {
      error: `Add a title that says what this is, such as “Book a consultation”. Without one, screen readers announce only “Content from ${host}”.`
    };
  return notes;
}

/** The theme's embeds: the Embed section and the Compact embed block, which show the same frame. */
export const isEmbedContract = (componentId: string | undefined): boolean => componentId === 'media.embed' || componentId === 'block.embed';

/**
 * Whether a copy's code still hands the named props, as they are, to every place it draws the tag (`<EmbedFrame {size}
 * {height} />`), and draws it at least once. A copy that sets one of them itself, or no longer draws the tag, reads its
 * props in its own way, so its Content keeps every field.
 */
export function passesProps(source: string | undefined, tag: string, props: string[]): boolean {
  const tags = (source ?? '').match(new RegExp(`<${tag}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'g')) ?? [];
  return tags.length > 0 && tags.every((t) => props.every((p) => t.includes(`{${p}}`) && !new RegExp(`[\\s{]${p}\\s*=`).test(t)));
}

/**
 * The embed properties its Content leaves out: the height, while the frame keeps an aspect ratio, since only a fixed
 * height reads it (embedFrameStyle). The height keeps its value for a switch back, and a shape bound to data, only
 * known where the page renders, leaves it in.
 */
export function embedHiddenProps(def: ComponentDefinition | undefined, props: Record<string, unknown>): string[] {
  // The theme's embed, or a copy of it made unique (its provenance names the embed), with the shape and height it
  // passes to the frame.
  if (
    !def ||
    !(
      isEmbedContract(def.componentId) ||
      (isEmbedContract(def.provenance?.componentId) && passesProps(def.source, 'EmbedFrame', ['size', 'height']))
    )
  )
    return [];
  if (def.properties.size?.type !== 'enum' || def.properties.height?.type !== 'number') return [];
  const size = props.size ?? def.properties.size.default;
  if (isBinding(size)) return [];
  const ratio = typeof size === 'string' && Object.hasOwn(EMBED_SIZES, size) ? EMBED_SIZES[size] : EMBED_SIZES['16:9'];
  return ratio ? ['height'] : [];
}
