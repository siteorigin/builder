/**
 * Making a source's recorded replies safe to commit to this public repository (#5607): what the recorder (recorder.ts)
 * writes, and what every committed set of replies is checked for (tests/unit/import-corpus-replay.test.ts).
 *
 * - **No secrets.** Each secret the source signs in with, in every form text carries it (as written, escaped as JSON
 *   writes it, encoded as an address or a form does), is written `${secret:<name>}`, as the replay reads it.
 * - **No personal data.** Each value that is the recording account's own (an email, a user's ID or name, a workspace's
 *   name) is written as a numbered stand-in of the same shape, the same one wherever it is in the recording, so nothing
 *   in the set says what it was.
 * - **No address that expires.** A picture's address signed for a while in its query (S3's, as Notion's uploads are)
 *   loses its signature, one a reply says expires (Notion's `expiry_time`) loses its whole query, and one Airtable signs
 *   in its path becomes a stable stand-in: in the replies that name it and in the request that fetched it alike, so the
 *   replay answers the address the set names with the bytes saved for it.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isSensitiveName, MIN_SECRET_LENGTH, secretForms } from '@shared/sources';
import { pathSigned, unsignedText, unsignedUrl } from '../../src/main/sources/protocol';
import { pngTextValues } from '../../src/main/project/photo-metadata';
import { sniff } from '../../src/main/safe-fetch/body';

/** Where an address Airtable signs in its path is written: a stable stand-in on a host of its own, never Airtable's. */
const PATH_SIGNED_HOST = 'https://signed-files.example.com';

/** Email addresses, as text holds them. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const IS_EMAIL = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/;
/** The domains whose addresses stand in for anyone's, which a set may hold. */
const STAND_IN_EMAIL = /@(?:[A-Za-z0-9-]+\.)*example\.(?:com|org|net)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX32 = /^[0-9a-f]{32}$/i;
/** An address Airtable signs in its path, as written in text, to where an address ends. */
const PATH_SIGNED_IN_TEXT =
  /(?:https?:)?\/\/(?:[A-Za-z0-9-]+\.)*airtableusercontent\.com(?::\d+)?(?:(?!&(?:quot|apos|lt|gt|#(?!38;)\d+|#x(?!26;)[0-9a-f]+);)[^\s"'<>()[\]{}`,\\])*/gi;

/** What text is in each form it may carry `v` in: as written, escaped as JSON writes it (`\/` too), and encoded. */
function textForms(v: string): string[] {
  return [...new Set([...secretForms(v), JSON.stringify(v).slice(1, -1).replace(/\//g, '\\/')])];
}

/** Each form, and each that holds escapes with them written in lower case as well (`%2b` for `%2B`), as some write them. */
const withLowerEscapes = (forms: readonly string[]) => [
  ...new Set(forms.flatMap((f) => [f, f.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())]))
];

/** Text written over: `from` by `to`, everywhere, or (`word`) only where no letter or digit runs on either side of it. */
type Pair = { from: string; to: string; word?: boolean };

/** Each of `pairs`' `from`, in every form, by the same form of its `to`, the longest first: one inside another is never half written. */
function formPairs(pairs: ReadonlyArray<readonly [string, string]>): Array<[string, string]> {
  const out = new Map<string, string>();
  for (const [from, to] of pairs) {
    const fs = [from, JSON.stringify(from).slice(1, -1), encodeURIComponent(from), new URLSearchParams({ v: from }).toString().slice(2)];
    const ts = [to, JSON.stringify(to).slice(1, -1), encodeURIComponent(to), new URLSearchParams({ v: to }).toString().slice(2)];
    fs.forEach((f, i) => out.has(f) || out.set(f, ts[i]));
    // Escaped as JSON writes it with its slashes escaped too (PHP's json_encode), and as a form writes a space.
    const slashed = (s: string) => JSON.stringify(s).slice(1, -1).replace(/\//g, '\\/');
    if (!out.has(slashed(from))) out.set(slashed(from), slashed(to));
    const plus = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
    if (!out.has(plus(from))) out.set(plus(from), plus(to));
    // And as a page writes it, its ampersands escaped (`&amp;`): an address in a post's HTML.
    const html = (s: string) => s.replace(/&/g, '&amp;');
    if (from.includes('&') && !out.has(html(from))) out.set(html(from), html(to));
  }
  return [...out].filter(([f]) => f.length > 0).sort(([a], [b]) => b.length - a.length);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What continues a word: a letter, a mark on one (a combining accent), or a digit. */
const LETTER = /[\p{L}\p{M}\p{N}]/u;

/** The character the run of escapes (`%E2%80%99`) right before `at`, or right after it (`after`), stands for. */
function escapedNeighbour(text: string, at: number, after: boolean): string | undefined {
  const ESCAPE = /^%[0-9A-Fa-f]{2}$/;
  let i = at;
  if (after) while (ESCAPE.test(text.slice(i, i + 3))) i += 3;
  else while (i >= 3 && ESCAPE.test(text.slice(i - 3, i))) i -= 3;
  if (i === at) return undefined;
  const chars = [...readEscapes(after ? text.slice(at, i) : text.slice(i, at))];
  return after ? chars[0] : chars.at(-1);
}

/**
 * Whether `len` characters at `at` are a word of their own: what is beside them on each side, written out or escaped
 * (`%20` a space, `%C3%A9` an `é`, `%CC%81` an accent on the letter before it), continues no word.
 */
function isWordAt(text: string, at: number, len: number): boolean {
  const before = escapedNeighbour(text, at, false) ?? [...text.slice(Math.max(0, at - 2), at)].at(-1);
  const after = escapedNeighbour(text, at + len, true) ?? [...text.slice(at + len, at + len + 2)][0];
  return !(before && LETTER.test(before)) && !(after && LETTER.test(after));
}

/** Every pair, found in one pass: at each place the longest that applies there, and no text written is read again. */
interface Replacer {
  pattern: RegExp | undefined;
  /** Every pair, the longest first. */
  sorted: readonly Pair[];
}

function replacer(pairs: readonly Pair[]): Replacer {
  // The longest first, and of two the same, the one that applies anywhere before the one only as a word.
  const sorted = [...pairs].filter((p) => p.from).sort((a, b) => b.from.length - a.from.length || Number(!!a.word) - Number(!!b.word));
  const froms = [...new Set(sorted.map((p) => p.from))].map(escapeRegExp);
  return { pattern: froms.length ? new RegExp(froms.join('|'), 'g') : undefined, sorted };
}

function replaceAll(text: string, r: Replacer): string {
  if (!r.pattern) return text;
  let out = '';
  let i = 0;
  for (;;) {
    r.pattern.lastIndex = i;
    const m = r.pattern.exec(text);
    if (!m) break;
    const at = m.index;
    // The longest pair that applies here: a name only as a word of its own, so a shorter one may where a longer is not.
    const p = r.sorted.find((q) => text.startsWith(q.from, at) && (!q.word || isWordAt(text, at, q.from.length)));
    out += text.slice(i, at) + (p ? p.to : text[at]);
    i = at + (p ? p.from.length : 1);
  }
  return out + text.slice(i);
}

/**
 * An address that expires, as one that does not: without its query's signature (unsignedUrl), or, signed by Airtable
 * in its path, on PATH_SIGNED_HOST by the digest of its host and path, its file's name kept.
 */
function unexpiring(url: string): string {
  if (pathSigned(url)) {
    const u = new URL(url.startsWith('//') ? `https:${url}` : url);
    // The bare host is the app's own stand-in (PATH_SIGNED_STAND_IN): Airtable serves its files from one beneath it.
    if (u.hostname.toLowerCase() === 'airtableusercontent.com') return url;
    const name = u.pathname.split('/').filter(Boolean).at(-1) ?? 'file';
    const id = createHash('sha256').update(`${u.hostname}${u.pathname}`).digest('hex').slice(0, 16);
    return `${PATH_SIGNED_HOST}/${id}/${name}`;
  }
  return unsignedUrl(url) ?? url;
}

/** `text` with every address in it that expires as one that does not (unexpiring). */
function unexpiringText(text: string): string {
  const query = unsignedText(text, false);
  if (!/airtableusercontent/i.test(query)) return query;
  // Each written out as its own stand-in, then one still encoded (a link's parameter) as the app's stand-in for all.
  return unsignedText(
    query.replace(PATH_SIGNED_IN_TEXT, (m) => unexpiring(m)),
    true
  );
}

/** Whether text holds an address that expires: one signed in its query or by Airtable in its path. */
const holdsExpiringAddress = (text: string) => unexpiringText(text) !== text;

/** A JSON text with every `\/` written `/`: the same strings, so an address in it reads as one. */
const unescapeSlashes = (json: string) => json.replace(/(?<!\\)((?:\\\\)*)\\\//g, '$1/');

export interface ScrubOptions {
  /** The secrets the source signed in with, by their names in its settings. */
  secrets: Readonly<Record<string, string>>;
  /** Text written as other text everywhere (the source's own address as the service's stand-in, say), in every form. */
  replace?: ReadonlyArray<readonly [string, string]>;
  /** The recording account's own values (an email, a user ID, a workspace's name), each written as a stand-in of its shape. */
  personal?: readonly string[];
}

/** What scrubs a recording: every value it must not keep, found in all of its replies first (`discover`), then written over. */
export interface Scrubber {
  /** Take what a reply holds that is the recording account's own, or an address it says expires, before anything is written. */
  discover(body: unknown): void;
  /** Take the email addresses a text holds as the recording account's own, unless they are stand-ins. */
  discoverText(text: string): void;
  /** Text with each secret its placeholder, each personal value its stand-in, each `replace` done, and no address that expires. */
  text(t: string): string;
  /** A JSON value with every string and key in it scrubbed as text, and an address a reply says expires without its query. */
  json<T>(v: T): T;
  /** An address as a request asked it, before it is split into its parts: one a reply said expires as it was written there. */
  url(u: string): string;
  /** The recording account's own values it found and was given, to check what it never writes over (a picture). */
  personal(): string[];
}

/** The `n`th stand-in for a value of `value`'s shape: an email for an email, a UUID for a UUID, and so on. */
function standIn(value: string, n: number): string {
  if (IS_EMAIL.test(value)) return `person-${n}@example.com`;
  if (UUID.test(value)) return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  if (HEX32.test(value)) return String(n).padStart(32, '0');
  if (/^https?:\/\//i.test(value)) return `https://people.example.com/${n}`;
  // A number (a WordPress author's ID) as a number, so a reply's field keeps its type.
  if (/^\d+$/.test(value)) return String(900000 + n);
  // No space, nothing an address escapes: a name in a picture's path stands in the same in its request.
  return `Person-${n}`;
}

/** An address that is an origin alone, as an address writes it (its default port left out); undefined when it is not one. */
function originOnly(v: string): string | undefined {
  if (!/^https?:\/\/[^/?#]+\/?$/i.test(v) || !URL.canParse(v)) return undefined;
  return new URL(v).origin;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether a personal value is a name, written as words: one with no shape of its own (an email, an ID, an address). */
const isName = (v: string) => standIn(v, 0).startsWith('Person-');

/** Whether a personal value is a number: written over where a reply holds it as one, or as a whole string, never in text. */
const isNumber = (v: string) => /^\d+$/.test(v);

export function scrubber(opts: ScrubOptions): Scrubber {
  const personal = new Map<string, string>();
  /** Addresses a reply says expire, each by its address without its query. */
  const expiring = new Map<string, string>();
  // Each secret in every form it is carried in as its placeholder written plainly, which the replay fills in with a
  // stand-in no address or JSON string needs to escape: an encoded placeholder would never be filled in.
  const secretPairs: Pair[] = Object.entries(opts.secrets)
    .filter(([name, v]) => {
      // Too short to find safely in what a source sends (`739` is in any number): never kept by passing unseen.
      if (typeof v === 'string' && v.length < MIN_SECRET_LENGTH)
        throw new Error(
          `The secret ${name} is shorter than ${MIN_SECRET_LENGTH} characters, too short to find in what the source sends: record with a longer one.`
        );
      return typeof v === 'string';
    })
    .flatMap(([name, v]) => withLowerEscapes(textForms(v)).map((from) => ({ from, to: `\${secret:${name}}` })));
  // Each replaced origin also as an address writes it (`https://x:443` as `https://x`), as a request's origin is read.
  const replacements = (opts.replace ?? []).flatMap(([from, to]): Array<[string, string]> => {
    const canonical = originOnly(from);
    return canonical && canonical !== from
      ? [
          [from, to],
          [canonical, originOnly(to) ?? to]
        ]
      : [[from, to]];
  });
  let pairs: Replacer = replacer([]);
  const rebuild = () => {
    const named = [...personal].filter(([v]) => isName(v));
    const rest = [...personal].filter(([v]) => !isName(v) && !isNumber(v));
    pairs = replacer([
      ...secretPairs,
      // An address a reply says expires, wherever else it is written too, as the one it is kept as.
      ...formPairs([...replacements, ...rest, ...expiring]).map(([from, to]) => ({ from, to })),
      // A name stands in only as a word of its own: "Rose" is not part of "Rosemary".
      ...formPairs(named).map(([from, to]) => ({ from, to, word: true }))
    ]);
  };
  const addPersonal = (v: string) => {
    // A name as short as two letters is written over as a word of its own; anything else from four characters.
    if (v.length < (isName(v) || isNumber(v) ? 1 : MIN_SECRET_LENGTH) || personal.has(v)) return;
    if (isName(v) && v.length < 2) return;
    if (IS_EMAIL.test(v) && STAND_IN_EMAIL.test(v)) return;
    personal.set(v, standIn(v, personal.size + 1));
    rebuild();
  };
  for (const v of opts.personal ?? []) addPersonal(v);
  rebuild();

  const text = (t: string) => (isNumber(t) && personal.has(t) ? personal.get(t)! : unexpiringText(replaceAll(expiring.get(t) ?? t, pairs)));
  const url = (u: string) => expiring.get(u) ?? unexpiring(u);
  const json = <T>(v: T): T => {
    const walk = (x: unknown): unknown =>
      typeof x === 'string'
        ? text(x)
        : typeof x === 'number' && personal.has(String(x))
          ? Number(personal.get(String(x)))
          : Array.isArray(x)
            ? x.map(walk)
            : isPlain(x)
              ? Object.fromEntries(Object.entries(x).map(([k, y]) => [text(k), walk(y)]))
              : x;
    return walk(v) as T;
  };
  const discoverText = (t: string) => {
    for (const m of t.matchAll(EMAIL)) addPersonal(m[0]);
  };
  const discover = (body: unknown) => {
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!isPlain(v)) return void (typeof v === 'string' && discoverText(v));
      // Notion's users: who made and last edited each page, and any person a property names.
      if (v.object === 'user') {
        for (const k of ['id', 'name', 'avatar_url']) if (typeof v[k] === 'string') addPersonal(v[k]);
        if (isPlain(v.person) && typeof v.person.email === 'string') addPersonal(v.person.email);
      }
      // A file whose address a reply says expires (Notion's uploads): kept without its query, whatever signs it.
      // Its stand-in names neither its host nor its path (Notion's holds the workspace's ID), and signs nothing.
      if (typeof v.url === 'string' && typeof v.expiry_time === 'string' && URL.canParse(v.url) && !v.url.startsWith(PATH_SIGNED_HOST)) {
        const u = new URL(v.url);
        const name = u.pathname.split('/').filter(Boolean).at(-1) ?? 'file';
        const id = createHash('sha256').update(`${u.origin}${u.pathname}`).digest('hex').slice(0, 16);
        expiring.set(v.url, `${PATH_SIGNED_HOST}/${id}/${name}`);
        rebuild();
      }
      // An Airtable attachment, by its own ID: the same stand-in however often Airtable signs its address anew.
      if (typeof v.id === 'string' && /^att[A-Za-z0-9]+$/.test(v.id) && typeof v.url === 'string' && pathSigned(v.url)) {
        const name = typeof v.filename === 'string' && /^[^/?#\s]+$/.test(v.filename) ? v.filename : 'file';
        const files: Array<[string, string]> = [[v.url, `${PATH_SIGNED_HOST}/${v.id}/${encodeURIComponent(name)}`]];
        if (isPlain(v.thumbnails))
          for (const [size, t] of Object.entries(v.thumbnails))
            if (isPlain(t) && typeof t.url === 'string' && pathSigned(t.url))
              files.push([t.url, `${PATH_SIGNED_HOST}/${v.id}/${encodeURIComponent(size)}/${encodeURIComponent(name)}`]);
        for (const [from, to] of files) expiring.set(from, to);
        rebuild();
      }
      for (const [k, x] of Object.entries(v)) {
        if (typeof x === 'string' && /^(?:email|workspace_name|workspace_id|owner_email)$/i.test(k)) addPersonal(x);
        walk(x);
      }
    };
    walk(body);
  };
  return { discover, discoverText, text, json, url, personal: () => [...personal.keys()] };
}

/**
 * A body's bytes as text, and how text is written back as such bytes: UTF-16 by its byte order mark (as a sheet may be
 * sent), UTF-8 when the bytes are, and otherwise Latin-1, each byte one character, which keeps every byte.
 */
export function textOf(bytes: Buffer): { text: string; utf8: boolean; encode(t: string): Buffer } {
  const le = Buffer.from([0xff, 0xfe]);
  const be = Buffer.from([0xfe, 0xff]);
  if (bytes.length % 2 === 0 && bytes.subarray(0, 2).equals(le))
    return { text: bytes.subarray(2).toString('utf16le'), utf8: false, encode: (t) => Buffer.concat([le, Buffer.from(t, 'utf16le')]) };
  if (bytes.length % 2 === 0 && bytes.subarray(0, 2).equals(be))
    return {
      text: Buffer.from(bytes.subarray(2)).swap16().toString('utf16le'),
      utf8: false,
      encode: (t) => Buffer.concat([be, Buffer.from(t, 'utf16le').swap16()])
    };
  const utf8 = bytes.toString('utf8');
  if (Buffer.from(utf8, 'utf8').equals(bytes)) return { text: utf8, utf8: true, encode: (t) => Buffer.from(t, 'utf8') };
  return { text: bytes.toString('latin1'), utf8: false, encode: (t) => Buffer.from(t, 'latin1') };
}

/** What a picture is by its first bytes. */
const PICTURES = new Set(['jpeg', 'png', 'gif', 'webp', 'avif', 'heic']);

/** Whether bytes are a picture's, whatever they were labelled or are named: those are no text. */
export const isPicture = (bytes: Buffer) => PICTURES.has(sniff(bytes));

/** Whether a content type names text, which a reply's body is scrubbed as; a picture's bytes are kept as they are. */
export const isTextType = (type: string) =>
  /^text\/|[/+](?:json|xml|javascript|x-www-form-urlencoded|csv)\b|^application\/(?:rss|atom|feed)/i.test(type);

/** Names of request parameters and headers that carry a credential: in a committed set, only ever a placeholder. */
/**
 * Whether a parameter or header name carries a credential, by the app's own words for one (isSensitiveName: `key`,
 * `token`, `secret`, `session`, `signature`, `jwt`), or a bypass (`x-vercel-protection-bypass`).
 */
const isCredentialName = (name: string) =>
  isSensitiveName(name) || /^(?:sid|session[-_]?id|access[-_]?token|private[-_]?token)$|bypass/i.test(name);

/** A parameter in an address anywhere in text: its name, then its value. */
const PARAMETER = /[?&;]([A-Za-z0-9_.-]{1,100})=([^&#;\s"<>\\]*)/g;

/**
 * A parameter's value as a reader reads it in a page: an apostrophe that opens it (`&#39;`, read) is no part of it, and
 * one that closes a quoted attribute ends it.
 */
const valuesOf = (v: string) => [v.split("'")[0], v.replace(/^'+/, '').split("'")[0]];

/** A run of escapes as it reads: UTF-8, or, when it is none, each escape a byte of its own (Latin-1). */
function readEscapes(run: string): string {
  try {
    return decodeURIComponent(run);
  } catch {
    return run.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
}

/** HTML's character references as they read (`&#97;` as `a`, `&amp;` as `&`): a link in a page as a reader follows it. */
const readReferences = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9A-Fa-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (m, dec?: string, hex?: string, name?: string) => {
    if (name) return { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }[name.toLowerCase()] ?? m;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

/**
 * Text and each form it reads as with its escapes and character references read (`%2F` as `/`, `&#97;` as `a`), once
 * and again, until reading them changes nothing: an address in a link in a link (`?to=https%3A%2F%2F…%253Ffile%253D…`)
 * as written out.
 */
function decodedForms(text: string): string[] {
  const read = (t: string) => {
    const out = [t];
    for (let i = 0; i < 8; i++) {
      const last = out.at(-1)!;
      const next = readReferences(last).replace(/(?:%[0-9A-Fa-f]{2})+/g, readEscapes);
      if (next === last) break;
      out.push(next);
    }
    return out;
  };
  // And as a form writes it, a space as `+` (`Ab%2bC+D` is `Ab+C D`), its character references read first
  // (`Ab%2BC&#43;D` is a form's `Ab%2BC+D`).
  const referenced = readReferences(text);
  return referenced.includes('+') ? [...read(text), ...read(referenced.replace(/\+/g, ' '))] : read(text);
}

const PLACEHOLDER = /^(?:(?:Bearer|Basic|Token) )?\$\{secret:[^}]+\}$/;

/** Every file under `dir`, by its path from there. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => statSync(join(dir, f)).isFile())
    .map((f) => relative(dir, join(dir, f)))
    .sort();
}

/** Every string in a JSON value, its keys included. */
function stringsOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (isPlain(v))
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      stringsOf(x, out);
    }
  return out;
}

/** Whether a JSON value holds a file whose address its reply says expires (Notion's `expiry_time`), with its query still on it. */
function saysExpiring(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(saysExpiring);
  if (!isPlain(v)) return false;
  if (typeof v.url === 'string' && typeof v.expiry_time === 'string' && !v.url.startsWith(`${PATH_SIGNED_HOST}/`)) return true;
  return Object.values(v).some(saysExpiring);
}

/** A stand-in's shape, by the field of an identity it stands in for. */
const STAND_IN_FIELD: Readonly<Record<string, RegExp>> = {
  id: /^00000000-0000-4000-8000-\d{12}$/,
  name: /^Person-\d+$/,
  avatar_url: /^https:\/\/people\.example\.com\/\d+$/,
  workspace_name: /^Person-\d+$/,
  workspace_id: /^(?:00000000-0000-4000-8000-\d{12}|0{20}\d{12})$/,
  owner_email: STAND_IN_EMAIL
};

/** The fields of a reply's identities (Notion's users, a workspace) that hold anything but a stand-in. */
function identityLeftovers(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) identityLeftovers(x, out);
  else if (isPlain(v)) {
    const fields = v.object === 'user' ? ['id', 'name', 'avatar_url'] : [];
    for (const k of [...fields, 'workspace_name', 'workspace_id', 'owner_email'])
      if (typeof v[k] === 'string' && v[k] && !STAND_IN_FIELD[k].test(v[k] as string)) out.push(k);
    for (const x of Object.values(v)) identityLeftovers(x, out);
  }
  return out;
}

interface CheckedRequest {
  origin?: string;
  path: string;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string>;
}

/**
 * Why the set of replies in `dir` is not safe to commit: any of `secrets` (the values it was recorded with) it still
 * holds in any form, as bytes or in a JSON string however escaped; any address in it that expires, in a reply or in the
 * address a capture asks; any email address that is no stand-in; and any credential a request sends that is not a
 * placeholder. Empty when it is.
 */
export function replySetProblems(dir: string, secrets: readonly string[] = [], personal: readonly string[] = []): string[] {
  const problems: string[] = [];
  const values = secrets.filter((s) => s.length >= MIN_SECRET_LENGTH);
  const secretTexts = withLowerEscapes(values.flatMap(textForms));
  for (const file of filesOf(dir)) {
    const bytes = readFileSync(join(dir, file));
    const raw = bytes.toString('latin1');
    // Text however it is encoded (UTF-8, UTF-16 by its mark, any other read byte by byte), whatever the file is named,
    // and a picture's bytes none.
    const isText = !isPicture(bytes);
    const utf8 = isText ? textOf(bytes).text : bytes.toString('utf8');
    let parsed: unknown;
    try {
      // Any file, a picture's too: a reply labelled a picture may be JSON all the same, and a reader take it as such.
      parsed = JSON.parse((isText ? utf8 : bytes.toString('utf8')).replace(/^\uFEFF/, '')) as unknown;
    } catch {
      parsed = undefined;
    }
    const strings = parsed === undefined ? [] : stringsOf(parsed);
    // Every text the file holds, each JSON string as a reader reads it, and each as it reads with its escapes read, as
    // many times as they are escaped: the checks below look at what a link holds however deep it is written.
    // A PNG's metadata as text, decompressed (the app's own reader); metadata too long or damaged to read is refused.
    const metadata = isText ? [] : pngTextValues(bytes);
    if (metadata === null) {
      problems.push(`${file} holds picture metadata that cannot be read to check`);
      continue;
    }
    const texts = [raw, ...(isText ? [unescapeSlashes(utf8)] : [bytes.toString('utf8')]), ...strings, ...metadata].flatMap(decodedForms);
    if (texts.some((t) => secretTexts.some((s) => t.includes(s)))) problems.push(`${file} holds the key it was recorded with`);
    // A picture's too, which is kept as it was sent: an address in its metadata is read like one in a page.
    if (texts.some(holdsExpiringAddress) || saysExpiring(parsed)) problems.push(`${file} holds an address that expires`);
    for (const f of new Set(identityLeftovers(parsed))) problems.push(`${file} holds a user's ${f} that is no stand-in`);
    // A link's credential (`?access_token=…`), whether or not the sync asks it: a placeholder, or nothing.
    const carried = new Set(
      texts.flatMap((t) =>
        [...t.matchAll(PARAMETER)]
          .filter(([, k, v]) => isCredentialName(k) && valuesOf(v).some((x) => x && !PLACEHOLDER.test(x)))
          .map(([, k]) => k)
      )
    );
    for (const k of carried) problems.push(`${file} holds an address that carries ${k} as something other than a secret’s placeholder`);
    // A picture's bytes are read for an email address only in its metadata.
    // A picture's metadata, and its bytes as they are (a JPEG's comment), are read for email addresses; its metadata for
    // the account's own values the scrubber found, which it never writes over in a picture.
    const readable = isText ? texts : [raw, ...metadata.flatMap(decodedForms)];
    // In a picture's metadata only: a short name is in any picture's bytes by chance.
    const described = metadata.flatMap(decodedForms);
    // A name as a word of its own (`Li` is no part of `Lightroom`), anything else wherever it is.
    const holds = (t: string, v: string) =>
      isName(v) ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(v)}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(t) : t.includes(v);
    if (personal.some((v) => described.some((t) => holds(t, v))))
      problems.push(`${file} holds a value of the recording account's own in its metadata`);
    for (const m of new Set(readable.flatMap((t) => [...t.matchAll(EMAIL)].map((x) => x[0]))))
      if (!STAND_IN_EMAIL.test(m)) problems.push(`${file} holds the email address ${m}`);
    if (!isText) continue;
    const exchanges =
      isPlain(parsed) && Array.isArray(parsed.exchanges)
        ? (parsed.exchanges as Array<{ request?: CheckedRequest; response?: { headers?: Record<string, string> } }>)
        : [];
    exchanges.forEach((x, i) => {
      const r = x?.request;
      if (!r || typeof r.path !== 'string') return;
      const said = `${file}’s exchange ${i}`;
      const pairs = Object.entries(r.query ?? {}).flatMap(([k, v]) =>
        Array.isArray(v) ? v.map((y): [string, string] => [k, y]) : [[k, v] as [string, string]]
      );
      const asked = `${r.origin ?? 'https://replay.invalid'}${r.path}${pairs.length ? `?${new URLSearchParams(pairs)}` : ''}`;
      if (holdsExpiringAddress(asked)) problems.push(`${said} asks an address that expires`);
      for (const [k, v] of pairs)
        if (isCredentialName(k) && !PLACEHOLDER.test(v)) problems.push(`${said} sends ${k} as something other than a secret’s placeholder`);
      for (const [h, v] of Object.entries(r.headers ?? {}))
        if (isCredentialName(h) && !PLACEHOLDER.test(v)) problems.push(`${said} sends ${h} as something other than a secret’s placeholder`);
      // A redirect's address is the next request's: its query is held to the same.
      const location = x?.response?.headers?.location;
      if (typeof location === 'string' && URL.canParse(location))
        for (const [k, v] of new URL(location).searchParams)
          if (isCredentialName(k) && !PLACEHOLDER.test(v))
            problems.push(`${said} redirects with ${k} as something other than a secret’s placeholder`);
    });
  }
  return problems;
}
