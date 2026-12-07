import type { ChatMention, ChatMentionKind } from './api';

/**
 * Items an AI chat message names with `@` (#1999): a page, a section on a page, a project component, a collection, an
 * entry, a library asset or a design token (#4544). Each one is written into the message as a token that carries its own IDs,
 * `@[Pricing](page:pg_x)`, so the words say which item they mean however many share its name, and the draft keeps them
 * through a restart, a recall and a retry with nothing kept beside it. The name in the brackets is what the author
 * reads; the IDs after it are what the request is about.
 */

export const MENTION_KINDS: readonly ChatMentionKind[] = ['page', 'section', 'component', 'collection', 'entry', 'asset', 'token'];

/** The most a message names: more is refused as unreadable, never cut. */
export const MAX_MENTIONS = 20;
/** The longest name a token carries, and the longest ID it can hold. */
const MAX_LABEL = 80;
const MAX_ID = 200;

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
  }
}

/** An ID as a token holds it: encoded, brackets too, so no ID can end the token early. A lone surrogate is never a real ID. */
const encodeId = (id: string): string =>
  encodeURIComponent(id.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')).replace(
    /[()!*']/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/** The token a mention is written into a message as. */
export function mentionToken(m: ChatMention): string {
  return `@[${mentionLabel(m.label)}](${m.kind}:${idsOf(m).map(encodeId).join('/')})`;
}

// An ID of up to 200 UTF-16 units encodes to at most 1,800 characters.
const TOKEN = /@\[([^[\]\\\n]{1,80})\]\((page|section|component|collection|entry|asset|token):([^()\s/]{1,1800}(?:\/[^()\s/]{1,1800})?)\)/g;

function decode(part: string): string | null {
  try {
    const id = decodeURIComponent(part);
    return id && id.length <= MAX_ID ? id : null;
  } catch {
    return null;
  }
}

/** One mention from a token's parts, or null when its IDs do not fit its kind. */
function fromParts(label: string, kind: ChatMentionKind, ids: string): ChatMention | null {
  const parts = ids.split('/').map(decode);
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
    const mention = fromParts(m[1], m[2] as ChatMentionKind, m[3]);
    if (mention) out.push({ start: m.index, end: m.index + m[0].length, mention });
  }
  return out;
}

/** What makes an item that item, whatever it was called when it was named. */
const identity = (m: ChatMention): string => JSON.stringify([m.kind, ...idsOf(m)]);

/** The same item, whatever it was called when it was named. */
export const sameMention = (a: ChatMention, b: ChatMention): boolean => identity(a) === identity(b);

/** The items a message names, each once, in the order it first names them: all of them, so a message naming more than a message carries can be refused rather than cut. */
export function messageMentions(text: string): ChatMention[] {
  const seen = new Set<string>();
  const out: ChatMention[] = [];
  for (const { mention } of mentionSpans(text)) {
    const key = identity(mention);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mention);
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
    }
  }
  return out;
}
