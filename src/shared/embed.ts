/**
 * Embedded content a page can show from another site: a booking calendar, an audio player, a newsletter form. The
 * author pastes the content's HTTPS address, or the embed code a service gives (one <iframe>), from which only the
 * address is read: no other markup or script of the paste reaches the site. The frame is sandboxed, and by default a
 * visitor's browser loads it only when the visitor presses Show. The editor reads addresses here; the exported site
 * runs its own copy of this reader (EMBED_JS in src/generator/embed.ts), which tests keep in step with this one.
 */
import { isBinding, type ComponentDefinition } from './types';

/** Embedded content, as its address names it. */
export interface EmbedSource {
  /** The frame's address, as the URL parser writes it. */
  src: string;
  /** The site it loads from, as a person reads it ("cal.com"). */
  host: string;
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

/** A Spotify page of one track, album, playlist, episode or show, maybe for one language (/intl-de/track/…). */
const SPOTIFY_PAGE = /^\/(?:intl-[a-z]+(?:-[a-z]+)?\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)\/?$/i;
/** Spotify's own players, as its embed code names them. */
const SPOTIFY_PLAYER = /^\/(?:embed\/(?:track|album|playlist|episode|show|artist)|embed-podcast\/(?:episode|show))\/[A-Za-z0-9]+\/?$/;

/**
 * The frame address for a Spotify address: Spotify lets other sites frame only its players, so a track, album,
 * playlist, episode or show page becomes its player, and any other page of open.spotify.com is null. Another site's
 * address stays as it is. The site's copy (EMBED_JS) reads Spotify the same way.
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

/** The frame's CSS size: its aspect ratio, or for `fixed` its height in pixels within the allowed range. */
export function embedFrameStyle(size: unknown, height: unknown): string {
  const ratio = typeof size === 'string' && Object.hasOwn(EMBED_SIZES, size) ? EMBED_SIZES[size] : EMBED_SIZES['16:9'];
  if (ratio) return `aspect-ratio: ${ratio}`;
  const n = typeof height === 'number' && Number.isFinite(height) ? Math.round(height) : EMBED_HEIGHT.default;
  return `height: ${Math.min(EMBED_HEIGHT.max, Math.max(EMBED_HEIGHT.min, n))}px`;
}

/** What the inspector says at an embed's fields: an error replaces the field's description, a hint adds to what it says. */
export type EmbedFieldNotes = Partial<Record<'url' | 'title', { hint?: string; error?: string }>>;

/** The inspector's word on an embed: whether its address is content it can show, where it loads from, and its title. */
export function embedFieldNotes(props: Record<string, unknown>): EmbedFieldNotes {
  const check = checkEmbedUrl(props.url);
  if (check.status === 'empty') return {};
  if (check.status === 'unsupported') return { url: { error: `${check.message} Visitors see nothing here until then.` } };
  const host = check.source.host;
  const when = props.clickToLoad === false ? 'as the page opens' : 'only when they press Show';
  const notes: EmbedFieldNotes = {
    url: {
      hint: `Content from ${host}. Visitors’ browsers load it from ${host} ${when}. The editor never loads it: see it on your published site.`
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
