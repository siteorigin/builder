import type { ChatMention, ChatMentionKind } from './api';

/**
 * Items an AI chat message names with `@` (#1999): a page, a section on a page, a project component, a collection, an
 * entry, a library asset, a design token (#4544) or another AI conversation, a design branch (#5174). Each one is written into the message as a token that carries its own IDs,
 * `@[Pricing](page:pg_x)`, so the words say which item they mean however many share its name, and the draft keeps them
 * through a restart, a recall and a retry with nothing kept beside it. The name in the brackets is what the author
 * reads; the IDs after it are what the request is about.
 *
 * Code added from the code editor (#4545) is written the same way: a file by its project path,
 * `@[Hero.svelte](file:src%2Flib%2FHero.svelte)`, and lines of it by the path and their range with their exact text
 * straight after as a JSON string, `@[Hero.svelte:12–20](code:src%2Flib%2FHero.svelte/12-20)"<script>\n…"`. The JSON
 * is one line and ends at its closing quote, and an `@[` in it is escaped, so nothing in the code is ever read as a
 * token of its own; the composer and the transcript show it as one chip.
 */

export const MENTION_KINDS: readonly ChatMentionKind[] = [
  'page',
  'section',
  'component',
  'collection',
  'entry',
  'asset',
  'token',
  'file',
  'code',
  'conversation'
];

/** The kinds the code editor adds (#4545), never offered by the `@` menu. */
export const isCodeMention = (m: ChatMention): m is Extract<ChatMention, { kind: 'file' | 'code' }> =>
  m.kind === 'file' || m.kind === 'code';

/** The most a message names: more is refused as unreadable, never cut. */
export const MAX_MENTIONS = 20;
/** The longest name a token carries, and the longest ID it can hold. */
const MAX_LABEL = 80;
const MAX_ID = 200;
/** The longest project path a file or code token carries. */
export const MAX_CODE_PATH = 1024;
/** The most text one code chip carries (#4545), in UTF-16 units: a longer selection is refused whole, never cut. */
export const MAX_CODE_CHARS = 8000;
/**
 * The longest message, as the draft keeps it, that the code editor adds a selection to (#4545): code that would take it
 * past this is refused whole.
 */
export const MAX_CODE_DRAFT_CHARS = 32000;
/** The highest line number a code token's range holds. */
const MAX_LINE = 9_999_999;

/** A name as a token can hold it: one line, no brackets, trimmed and capped. Never empty. */
export function mentionLabel(name: string): string {
  const clean = name
    .replace(/[[\]\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Cut by UTF-16 units, as the token is read, never inside a surrogate pair.
  const head = clean.slice(0, MAX_LABEL - 1).replace(/[\uD800-\uDBFF]$/, '');
  const cut = clean.length > MAX_LABEL ? `${head.trimEnd()}…` : clean;
  return cut || 'Untitled';
}

/** The IDs a mention's token carries after its kind: one, or the parent and the item for a section or an entry. */
function idsOf(m: ChatMention): string[] {
  switch (m.kind) {
    case 'page':
      return [m.pageId];
    case 'section':
      return [m.pageId, m.nodeId];
    case 'component':
      return [m.definitionId];
    case 'collection':
      return [m.collectionId];
    case 'entry':
      return [m.collectionId, m.entryId];
    case 'asset':
      return [m.assetId];
    case 'token':
      return [m.tokenId];
    case 'file':
      return [m.path];
    case 'code':
      return [m.path, `${m.startLine}-${m.endLine}`];
    case 'conversation':
      return [m.conversationId];
  }
}

/** Lines `a`–`b` as a chip names them: `12–20`, or `12` for one. */
export const lineRange = (a: number, b: number): string => (a === b ? `${a}` : `${a}–${b}`);

/** A path's last part: what a file chip is called. */
const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The chip a project file is named by (#4545): its name, the rest of its path being in the token. */
export const fileMention = (path: string): Extract<ChatMention, { kind: 'file' }> => ({ kind: 'file', path, label: baseName(path) });

/** The chip lines of a project file are named by (#4545): its name and their range, with their exact text. */
export const codeMention = (path: string, startLine: number, endLine: number, code: string): Extract<ChatMention, { kind: 'code' }> => ({
  kind: 'code',
  path,
  startLine,
  endLine,
  code,
  label: `${baseName(path)}:${lineRange(startLine, endLine)}`
});

/** Code as a token carries it: as JSON, with every `@[` escaped, so nothing in it reads as a token. */
const codeJson = (code: string): string => JSON.stringify(code).replace(/@\[/g, '@\\u005b');

/** An ID as a token holds it: encoded, brackets too, so no ID can end the token early. A lone surrogate is never a real ID. */
const encodeId = (id: string): string =>
  encodeURIComponent(id.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')).replace(
    /[()!*']/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** The token a mention is written into a message as. */
export function mentionToken(m: ChatMention): string {
  const ids = m.kind === 'code' ? `${encodeId(m.path)}/${m.startLine}-${m.endLine}` : idsOf(m).map(encodeId).join('/');
  return `@[${mentionLabel(m.label)}](${m.kind}:${ids})${m.kind === 'code' ? codeJson(m.code ?? '') : ''}`;
}

// An ID of up to 200 UTF-16 units encodes to at most 1,800 characters, and a path of up to 1,024 to at most 9,216. A
// code token's text follows its range as one JSON string, which never holds "@[" as itself (mentionToken writes it
// escaped): a string left open by hand ends at the next token instead of taking it in.
const TOKEN =
  /@\[([^[\]\\\n]{1,80})\]\((?:(page|section|component|collection|entry|asset|token|conversation):([^()\s/]{1,1800}(?:\/[^()\s/]{1,1800})?)\)|(file):([^()\s/]{1,9216})\)|(code):([^()\s/]{1,9216})\/([1-9]\d{0,6})-([1-9]\d{0,6})\)("(?:[^"\\\n@]|@(?!\[)|\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4}))*"))/g;

function decode(part: string, max = MAX_ID): string | null {
  try {
    const id = decodeURIComponent(part);
    return id && id.length <= max ? id : null;
  } catch {
    return null;
  }
}

/** A project file's path: relative, within the project, on one line. */
const pathOk = (p: unknown): p is string =>
  typeof p === 'string' &&
  p.length > 0 &&
  p.length <= MAX_CODE_PATH &&
  !/[\n\r\0]/.test(p) &&
  !/^(?:[\\/]|[A-Za-z]:)/.test(p) &&
  !p.split(/[\\/]/).includes('..');

/** The text a code token's JSON holds, or null when it is not one JSON string within what a chip carries. */
function readCode(json: string | undefined): string | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    return typeof v === 'string' && v.length <= MAX_CODE_CHARS ? v : null;
  } catch {
    return null;
  }
}

/** A conversation's ID, as its file is named (shared/conversations CONVERSATION_ID, which reads this module). */
const conversationIdOk = (v: unknown): v is string => typeof v === 'string' && /^c_[a-z0-9]{1,198}$/.test(v);

/** A code token's range, from 1, start no later than end. */
const rangeOk = (a: number, b: number) => Number.isInteger(a) && Number.isInteger(b) && a >= 1 && a <= b && b <= MAX_LINE;

/** One mention from a token's parts, or null when its IDs do not fit its kind. */
function fromParts(label: string, kind: ChatMentionKind, ids: string): ChatMention | null {
  const parts = ids.split('/').map((p) => decode(p));
  if (parts.some((p) => p === null)) return null;
  const [a, b] = parts as string[];
  const two = parts.length === 2;
  switch (kind) {
    case 'page':
      return two ? null : { kind, pageId: a, label };
    case 'section':
      return two ? { kind, pageId: a, nodeId: b, label } : null;
    case 'component':
      return two ? null : { kind, definitionId: a, label };
    case 'collection':
      return two ? null : { kind, collectionId: a, label };
    case 'entry':
      return two ? { kind, collectionId: a, entryId: b, label } : null;
    case 'asset':
      return two ? null : { kind, assetId: a, label };
    case 'token':
      return two ? null : { kind, tokenId: a, label };
    case 'conversation':
      return two || !conversationIdOk(a) ? null : { kind, conversationId: a, label };
    default:
      return null;
  }
}

/** One token found in a message: where it is, and what it names. */
export interface MentionSpan {
  start: number;
  end: number;
  mention: ChatMention;
}

/** Every token in a message, in order. A token that does not read as one is left as the words it is. */
export function mentionSpans(text: string): MentionSpan[] {
  const out: MentionSpan[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const mention = m[2]
      ? fromParts(m[1], m[2] as ChatMentionKind, m[3])
      : m[4]
        ? fileFrom(m[1], m[5])
        : codeFrom(m[1], m[7], m[8], m[9], m[10]);
    if (mention) out.push({ start: m.index, end: m.index + m[0].length, mention });
  }
  return out;
}

function fileFrom(label: string, part: string): ChatMention | null {
  const path = decode(part, MAX_CODE_PATH);
  return path && pathOk(path) ? { kind: 'file', path, label } : null;
}

function codeFrom(label: string, part: string, a: string, b: string, json: string | undefined): ChatMention | null {
  const path = decode(part, MAX_CODE_PATH);
  const startLine = Number(a);
  const endLine = Number(b);
  const code = readCode(json);
  if (!path || !pathOk(path) || !rangeOk(startLine, endLine) || code === null) return null;
  return { kind: 'code', path, startLine, endLine, label, code };
}

/** What makes an item that item, whatever it was called when it was named: lines of a file by their range alone. */
const identity = (m: ChatMention): string => JSON.stringify([m.kind, ...idsOf(m)]);

/** The same item, whatever it was called when it was named. */
export const sameMention = (a: ChatMention, b: ChatMention): boolean => identity(a) === identity(b);

/**
 * The items a message names, each once, in the order it first names them: all of them, so a message naming more than a
 * message carries can be refused rather than cut. Code is listed by its file and lines alone: its text is in the words.
 */
export function messageMentions(text: string): ChatMention[] {
  const seen = new Set<string>();
  const out: ChatMention[] = [];
  for (const { mention } of mentionSpans(text)) {
    const key = identity(mention);
    if (seen.has(key)) continue;
    seen.add(key);
    if (mention.kind === 'code') {
      const { code: _code, ...meta } = mention;
      out.push(meta);
    } else out.push(mention);
  }
  return out;
}

/**
 * A message with each token as a neutral word for its kind (`@page`): what the request's own words ask, read without
 * the names it mentions, so an item called "Update the project description" never reads as asking for that.
 */
export function maskMentions(text: string): string {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    out += `${text.slice(at, s.start)}@${s.mention.kind}`;
    at = s.end;
  }
  return out + text.slice(at);
}

/**
 * A message with the code of each code token left out, the token still naming its file and lines (#4545): for a line
 * that sums up what was asked, where a long snippet would crowd out the author's own words.
 */
/**
 * The author's own words, for reading what they ask (#4545): each file and code chip is a bare `@`, so neither the code,
 * nor a file's name, nor a word standing in for them (a page may be called Code) can ask for, consent to or name anything.
 * With `end`, chips after the last words are left out, so words that end the request still end it ("… here").
 */
export function maskCode(text: string, end = false): string {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    if (s.mention.kind !== 'code' && s.mention.kind !== 'file') continue;
    out += `${text.slice(at, s.start)}@`;
    at = s.end;
  }
  out += text.slice(at);
  return end ? out.replace(/(?:\s*@)+\s*$/, '') : out;
}

/** The words with each file and code chip as its name (`@Hero.svelte:12–20`): short and whole wherever they are cut. */
export function codeAsNames(text: string): string {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    if (s.mention.kind !== 'code' && s.mention.kind !== 'file') continue;
    out += `${text.slice(at, s.start)}@${s.mention.label}`;
    at = s.end;
  }
  return out + text.slice(at);
}

export function withoutCode(text: string): string {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    if (s.mention.kind !== 'code') continue;
    out += text.slice(at, s.start) + mentionToken({ ...s.mention, code: undefined }).replace(/""$/, '');
    at = s.end;
  }
  return out + text.slice(at);
}

/** A message with each token as the name it shows, `@Pricing`: for a line that quotes it, such as a draft's label. */
export function plainMentions(text: string): string {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    out += `${text.slice(at, s.start)}@${s.mention.label}`;
    at = s.end;
  }
  return out + text.slice(at);
}

const idOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;

/**
 * The mentions a request was sent with, as main reads them from the renderer: each a known kind with the IDs it needs
 * as text, and no more than a message carries. Null when any cannot be read; undefined for none.
 */
export function readMentions(value: unknown): ChatMention[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_MENTIONS) return null;
  const out: ChatMention[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    if (typeof r.label !== 'string' || r.label.length > 200 || !MENTION_KINDS.includes(r.kind as ChatMentionKind)) return null;
    const label = r.label;
    switch (r.kind as ChatMentionKind) {
      case 'page':
        if (!idOk(r.pageId)) return null;
        out.push({ kind: 'page', pageId: r.pageId, label });
        break;
      case 'section':
        if (!idOk(r.pageId) || !idOk(r.nodeId)) return null;
        out.push({ kind: 'section', pageId: r.pageId, nodeId: r.nodeId, label });
        break;
      case 'component':
        if (!idOk(r.definitionId)) return null;
        out.push({ kind: 'component', definitionId: r.definitionId, label });
        break;
      case 'collection':
        if (!idOk(r.collectionId)) return null;
        out.push({ kind: 'collection', collectionId: r.collectionId, label });
        break;
      case 'entry':
        if (!idOk(r.collectionId) || !idOk(r.entryId)) return null;
        out.push({ kind: 'entry', collectionId: r.collectionId, entryId: r.entryId, label });
        break;
      case 'asset':
        if (!idOk(r.assetId)) return null;
        out.push({ kind: 'asset', assetId: r.assetId, label });
        break;
      case 'token':
        if (!idOk(r.tokenId)) return null;
        out.push({ kind: 'token', tokenId: r.tokenId, label });
        break;
      case 'conversation':
        if (!conversationIdOk(r.conversationId)) return null;
        out.push({ kind: 'conversation', conversationId: r.conversationId, label });
        break;
      case 'file':
        if (!pathOk(r.path)) return null;
        out.push({ kind: 'file', path: r.path, label });
        break;
      case 'code':
        // By its file and lines: the code itself is read from the message's words.
        if (!pathOk(r.path) || typeof r.startLine !== 'number' || typeof r.endLine !== 'number' || !rangeOk(r.startLine, r.endLine))
          return null;
        out.push({ kind: 'code', path: r.path, startLine: r.startLine, endLine: r.endLine, label });
        break;
    }
  }
  return out;
}
