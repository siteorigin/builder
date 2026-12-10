import type { ChatMention, ConversationSummary } from '@shared/api';
import type { ProjectState, TokenDef, TokenGroup } from '@shared/types';
import { maskMentions, mentionLabel, mentionSpans, mentionToken, messageMentions } from '@shared/chat-mentions';
import { axesOf } from '@shared/variants';
import { entryRoute, orderedEntries } from '@shared/collections';
import { displayName } from '@engine/tree';
import { effectiveTokens } from '@engine/effective-tokens';
import { followToken, tokenVar } from '@shared/styles';
import { attachableRef } from './chatDrafts';
import { pageChoices } from './page-switch';
import { GRID_COLUMNS } from '@shared/site-grid';

/**
 * The `@` menu of the AI chat composer (#1999): what is being typed after an `@`, the project's items that match it,
 * and the message with the chosen one written in as its token (shared/chat-mentions).
 */

/** The `@` being typed at the caret: where it starts, and the words typed after it. */
export interface MentionQuery {
  start: number;
  end: number;
  query: string;
}

/** The longest words matched loosely, each found anywhere in a row: longer ones match only a name that starts with them. */
const LOOSE_QUERY = 40;

/** Whether the words close a bracket left open before their `@`, as in "(see @Pricing)": the name ended before it. */
function closesOuter(before: string, query: string): boolean {
  let outer = 0;
  for (const c of maskMentions(before.slice(before.lastIndexOf('\n') + 1))) {
    if (c === '(') outer++;
    else if (c === ')' && outer > 0) outer--;
  }
  if (!outer) return false;
  let own = 0;
  for (const c of query) {
    if (c === '(') own++;
    else if (c === ')' && --own < 0) return true;
  }
  return false;
}

/**
 * The `@` the caret is typing a name after, or null. It starts the text or follows a space or an opening bracket, so
 * an email address is never one; the words after it stay on one line, can hold spaces and parentheses but never start
 * with a space, end at a ")" that closes a bracket the `@` sits inside, and never reach into a token already written.
 */
export function mentionQuery(text: string, caret: number | null): MentionQuery | null {
  if (caret === null || caret < 1 || caret > text.length) return null;
  const at = text.lastIndexOf('@', caret - 1);
  if (at < 0) return null;
  if (at > 0 && !/[\s([{"'“‘]/.test(text[at - 1])) return null;
  const query = text.slice(at + 1, caret);
  if (/[\n@[\]]/.test(query) || /^\s/.test(query) || closesOuter(text.slice(0, at), query)) return null;
  if (mentionSpans(text).some((s) => caret > s.start && caret <= s.end)) return null;
  return { start: at, end: caret, query };
}

/**
 * Whether the menu shows for what is typed: always with rows to choose from. With none, only one short word says that
 * nothing matches; words with a space in them, or a long run such as a package name, were not a name after all.
 */
export const mentionMenuShows = (query: string, rows: number): boolean => rows > 0 || (query.length <= LOOSE_QUERY && !/\s/.test(query));

export type MentionGroup =
  'Pages' | 'Sections' | 'Components' | 'Collections' | 'Entries' | 'Images and documents' | 'Design tokens' | 'Conversations';

/** One row of the menu: what it names, how it reads, and the item it writes in. */
export interface MentionOption {
  key: string;
  group: MentionGroup;
  label: string;
  /** What tells it apart: a page's address, the page a section is on, an entry's collection. */
  detail: string;
  mention: ChatMention;
  /** A colour token's colour, as its value comes to through any links: what its swatch paints. */
  swatch?: string;
}

/** The most rows one group lists, with and without words typed, and in all. */
const PER_GROUP = 6;
const PER_GROUP_BROWSING = 4;
/** Room for every group's best matches, so an exact name in the last group is never cut. */
const MAX_OPTIONS = PER_GROUP * 8;

/** What each kind of design token is called, as one of its rows reads. */
export const TOKEN_GROUP_NAMES: Record<TokenGroup, string> = {
  color: 'Color',
  font: 'Font',
  text: 'Text style',
  space: 'Spacing',
  container: 'Page width',
  radius: 'Corner',
  shadow: 'Shadow',
  border: 'Border'
};

/** The first family of a font stack, unquoted: `"Inter", sans-serif` reads Inter. */
const firstFamily = (stack: string) =>
  stack
    .split(',')[0]
    .trim()
    .replace(/^["']|["']$/g, '');

/**
 * A token's value as a row shows it, through any links to another token: a colour or a size as written, a font by its
 * first family, a text style by its family at its size (a size can be a clamp() with commas of its own). Empty when it
 * comes to nothing readable.
 */
export function tokenValueText(tokens: TokenDef[], token: TokenDef): string {
  const v = followToken(tokens, token.id);
  if (typeof v === 'string') return token.group === 'font' ? firstFamily(v) : v.replace(/\s+/g, ' ').trim();
  if (!v || typeof v !== 'object' || !('size' in v)) return '';
  const f = v.family;
  const stack = typeof f === 'string' ? f : f && typeof f === 'object' && 'token' in f ? followToken(tokens, String(f.token)) : '';
  return [
    typeof stack === 'string' ? firstFamily(stack) : '',
    typeof v.size === 'string' ? v.size : typeof v.size === 'number' && Number.isFinite(v.size) ? String(v.size) : ''
  ]
    .filter(Boolean)
    .join(' at ');
}

/** A design token as a mention row: its name, its kind and value, and for a colour, its swatch. */
function tokenRow(tokens: TokenDef[], t: TokenDef): Omit<MentionOption, 'group'> {
  const label = text(t.label, t.id);
  const value = tokenValueText(tokens, t);
  return {
    key: `token:${t.id}`,
    label,
    detail: value ? `${TOKEN_GROUP_NAMES[t.group] ?? t.group}: ${value}` : (TOKEN_GROUP_NAMES[t.group] ?? t.group),
    mention: { kind: 'token', tokenId: t.id, label },
    ...(t.group === 'color' && value ? { swatch: withSiteColors(tokens, value) } : {})
  };
}

/** A colour with the site's own colour variables in it (a color-mix() of var(--so-color-accent)) filled in, as Site styles reads it. */
function withSiteColors(tokens: TokenDef[], value: string): string {
  let out = value;
  for (let i = 0; i < 4 && /var\(\s*--so-/i.test(out); i++)
    out = out.replace(/var\(\s*(--so-[a-z0-9-]+)\s*(?:,[^()]*)?\)/gi, (m, name: string) => {
      const t = tokens.find((x) => x.group === 'color' && tokenVar(x.id) === name);
      const v = t ? followToken(tokens, t.id) : undefined;
      return typeof v === 'string' ? v : m;
    });
  return out;
}

/** The site's design tokens, as Site styles lists them, each once: a token the project redefines is its own. */
function siteTokens(state: ProjectState): TokenDef[] {
  try {
    const seen = new Set<string>();
    // Only an ID a mention's token can carry (MAX_ID in shared/chat-mentions): a longer one could never be sent with its item.
    return effectiveTokens(state).filter(
      (t) => t && typeof t.id === 'string' && t.id.length > 0 && t.id.length <= 200 && !seen.has(t.id) && (seen.add(t.id), true)
    );
  } catch {
    // A theme that is not installed has no tokens to name.
    return [];
  }
}

/**
 * The tokens a token chip in the composer can be swapped for (#4544): every token of its group, in the order Site
 * styles lists them, as mention rows, with which of them it names now. Empty when the token is no longer in the site.
 */
export function tokenSiblings(
  state: ProjectState,
  tokenId: string
): { rows: Array<Omit<MentionOption, 'group'>>; group: TokenGroup } | null {
  const tokens = siteTokens(state);
  const own = tokens.find((t) => t.id === tokenId);
  if (!own) return null;
  // Every row is of the one group, so each says only its value.
  return {
    group: own.group,
    // Same-named tokens of the group are told apart by their IDs, as the `@` menu tells them.
    rows: withTwinIds(
      // The site's column count is no size: it swaps with no width, and no width with it (#4899).
      tokens
        .filter((t) => t.group === own.group && (t.id === GRID_COLUMNS) === (own.id === GRID_COLUMNS))
        .map((t) => ({ ...tokenRow(tokens, t), detail: tokenValueText(tokens, t) })),
      'tokenId'
    )
  };
}

/** Text as it is compared: a decomposed accent, as macOS names files, reads the same as a composed one. */
const fold = (s: string) => s.normalize('NFKC').toLowerCase();

const words = (q: string) => fold(q).split(/\s+/).filter(Boolean);

/** How well a row matches: 0 for its name starting with the query, 1 for a word of it starting so, 2 for anything else, null for no match. */
function rank(q: string[], label: string, detail: string): number | null {
  if (!q.length) return 2;
  const name = fold(label).replace(/\s+/g, ' ').trim();
  const phrase = q.join(' ');
  if (name.startsWith(phrase)) return 0;
  // A long run of words is a long title being typed, or the message going on after an `@`: Enter must not replace that.
  // Decided before any word is looked for, so a long paste costs one comparison a row.
  if (phrase.length > LOOSE_QUERY) return null;
  const hay = `${name} ${fold(detail)}`;
  if (!q.every((w) => hay.includes(w))) return null;
  return name.split(/[\s\-_/.,:·()]+/).some((w) => w.startsWith(q[0])) ? 1 : 2;
}

/**
 * Rows that share a name, told apart by their IDs in their detail, as attached images are (two images called "Roof
 * install" are otherwise the same row to the eye and to a screen reader).
 */
function withTwinIds(
  rows: Array<Omit<MentionOption, 'group'>>,
  field: 'definitionId' | 'assetId' | 'tokenId' | 'conversationId',
  /** What rows must share besides their name to read the same: a token's kind, which its detail starts with. */
  kin: (row: Omit<MentionOption, 'group'>) => string = () => ''
): Array<Omit<MentionOption, 'group'>> {
  const twin = (r: Omit<MentionOption, 'group'>) => `${fold(r.label)}\n${kin(r)}`;
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(twin(r), (counts.get(twin(r)) ?? 0) + 1);
  return rows.map((row) => {
    const id = (row.mention as Record<string, unknown>)[field];
    return (counts.get(twin(row)) ?? 0) > 1 && typeof id === 'string' ? { ...row, detail: `${row.detail}, ${id}` } : row;
  });
}

const text = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

/** The family a conversation belongs to (#5166): the first of it, which every fork of it names. */
const familyOf = (c: Pick<ConversationSummary, 'id' | 'lineage'>) => c.lineage?.rootId ?? c.id;

/** How conversation `c` is related to the open one, `open` (#5174), in words. */
export function branchRelation(c: ConversationSummary, open: ConversationSummary | undefined): string {
  const turn = (n: number) => `turn ${n}`;
  if (open && c.lineage?.parentId === open.id) return `Forked from this conversation at ${turn(c.lineage.turnNumber)}`;
  if (open?.lineage?.parentId === c.id) return 'This conversation was forked from it';
  if (open && familyOf(c) === familyOf(open)) {
    if (c.lineage && open.lineage && c.lineage.parentId === open.lineage.parentId) return 'Sibling branch';
    return c.lineage
      ? `Branch of this family, forked from ${text(c.lineage.parentTitle, 'Untitled')}`
      : 'First conversation of this family';
  }
  return c.lineage ? `Forked from ${text(c.lineage.parentTitle, 'Untitled')} at ${turn(c.lineage.turnNumber)}` : 'Conversation';
}

/** What a branch's design changed (#5171), in words: its colours, fonts, spacing, shapes and sections, by count. */
export function branchChange(c: ConversationSummary): string {
  const n = c.design?.counts;
  if (!n) return '';
  const count = (k: number, one: string, many: string) => (k ? `${k} ${k === 1 ? one : many}` : '');
  const parts = [
    count(n.color, 'color', 'colors'),
    count(n.typography, 'font or text style', 'fonts and text styles'),
    count(n.spacing, 'spacing', 'spacings'),
    count(n.shape, 'corner or shadow', 'corners and shadows'),
    count(n.pages, 'page', 'pages'),
    count(n.sections, 'section', 'sections'),
    count(n.components, 'component', 'components')
  ].filter(Boolean);
  if (!parts.length) return 'Design unchanged';
  return `${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]} changed`;
}

/**
 * The conversations an `@` can name (#5174), as mention rows: every one but the open one, its own branches and
 * siblings (its family) first, then the rest, each in the list's order (the most recently active first). `family`
 * collects the keys of the family's rows, which rank ahead of the rest whatever is typed.
 */
function conversationRows(
  list: ConversationSummary[],
  openId: string | null | undefined,
  family: Set<string>
): Array<Omit<MentionOption, 'group'>> {
  const open = list.find((c) => c.id === openId);
  const others = list.filter((c) => c && typeof c.id === 'string' && c.id !== openId && c.id.length <= 200);
  const root = open ? familyOf(open) : null;
  const ordered = [...others.filter((c) => familyOf(c) === root), ...others.filter((c) => familyOf(c) !== root)];
  for (const c of ordered) if (familyOf(c) === root) family.add(`conversation:${c.id}`);
  const rows = ordered.map((c): Omit<MentionOption, 'group'> => {
    const label = text(c.title, 'Untitled conversation');
    const change = branchChange(c);
    const swatch = c.design?.colors.find((x) => x.changed)?.value;
    const relation = branchRelation(c, open);
    return {
      key: `conversation:${c.id}`,
      label,
      // How it is related to the open one, then what its design changed.
      detail: change ? `${relation}, ${change.charAt(0).toLowerCase()}${change.slice(1)}` : relation,
      ...(swatch ? { swatch } : {}),
      mention: { kind: 'conversation', conversationId: c.id, label }
    };
  });
  // Two branches of one name are told apart by their IDs.
  return withTwinIds(rows, 'conversationId');
}

/**
 * The project's items an `@` can name that match the query, by group: pages with their addresses; the sections of the
 * page shown and of any page the message already names; the project's own components; collections and their entries;
 * and library images and documents. Each group lists its best matches first, a few of them while nothing is typed.
 */
export function mentionOptions(
  state: ProjectState,
  query: string,
  opts: {
    pageId?: string | null;
    text?: string;
    /** The project's conversations, as main lists them (#5174), and the one open: the others can be named. */
    conversations?: ConversationSummary[];
    conversationId?: string | null;
  } = {}
): MentionOption[] {
  const q = words(query);
  const cap = q.length ? PER_GROUP : PER_GROUP_BROWSING;
  const groups: Array<{ group: MentionGroup; rows: Array<Omit<MentionOption, 'group'>> }> = [];
  const add = (group: MentionGroup, rows: Array<Omit<MentionOption, 'group'>>) => groups.push({ group, rows });

  const pages = pageChoices(state);
  add(
    'Pages',
    pages.map((p) => ({
      key: `page:${p.id}`,
      label: text(p.title, 'Untitled page'),
      detail: p.address,
      mention: { kind: 'page', pageId: p.id, label: text(p.title, 'Untitled page') }
    }))
  );

  // The page shown first, then those the message names, each once.
  const named = opts.text ? messageMentions(opts.text).flatMap((m) => (m.kind === 'page' || m.kind === 'section' ? [m.pageId] : [])) : [];
  const sectionPages = [...new Set([opts.pageId, ...named].filter((id): id is string => !!id && Object.hasOwn(state.pages, id)))];
  add(
    'Sections',
    sectionPages.flatMap((pageId) => {
      const page = state.pages[pageId];
      const title = text(page.title, 'Untitled page');
      const roots = (page.rootIds ?? []).filter((id) => Object.hasOwn(page.nodes, id));
      return roots.map((nodeId, i) => {
        const node = page.nodes[nodeId];
        const label = text(displayName(state, node), 'Section');
        return {
          key: `section:${pageId}/${nodeId}`,
          label,
          detail: `Section ${i + 1} of ${roots.length} on ${title}`,
          mention: { kind: 'section', pageId, nodeId, label }
        };
      });
    })
  );

  add(
    'Components',
    withTwinIds(
      Object.values(state.components)
        .filter((d) => d && d.owner === 'project')
        .sort((a, b) => text(a.name, '').localeCompare(text(b.name, '')))
        .map((d) => ({
          key: `component:${d.id}`,
          label: text(d.name, 'Untitled component'),
          detail: d.kind === 'code' ? 'Code component' : 'Component',
          mention: { kind: 'component', definitionId: d.id, label: text(d.name, 'Untitled component') }
        })),
      'definitionId'
    )
  );

  const collections = Object.entries(state.collections ?? {}).filter(([, c]) => c && c.settings && c.entries);
  add(
    'Collections',
    collections.map(([id, c]) => {
      const count = Object.keys(c.entries).length;
      const name = text(c.settings.name, id);
      return {
        key: `collection:${id}`,
        label: name,
        detail: `${count} ${count === 1 ? 'entry' : 'entries'}`,
        mention: { kind: 'collection', collectionId: id, label: name }
      };
    })
  );
  add(
    'Entries',
    collections.flatMap(([id, c]) => {
      const name = text(c.settings.name, id);
      return orderedEntries(c)
        .filter((e) => e && typeof e.id === 'string')
        .map((e) => {
          const label = text(e.title, 'Untitled');
          const route = entryRoute(c, e);
          return {
            key: `entry:${id}/${e.id}`,
            label,
            detail: route ? `${route} in ${name}` : name,
            mention: { kind: 'entry', collectionId: id, entryId: e.id, label }
          };
        });
    })
  );

  add(
    'Images and documents',
    withTwinIds(
      Object.values(state.assets?.assets ?? {}).flatMap((a) => {
        const ref = attachableRef(a);
        // A font file can be attached to a message (#2021), but it is never something to name in one.
        if (!ref || ref.kind === 'font') return [];
        return [
          {
            key: `asset:${ref.assetId}`,
            label: ref.name,
            detail: ref.kind === 'document' ? (ref.format ?? 'Document') : 'Image',
            mention: { kind: 'asset', assetId: ref.assetId, label: ref.name } as ChatMention
          }
        ];
      }),
      'assetId'
    )
  );

  const tokens = siteTokens(state);
  const groupOf = new Map(tokens.map((t) => [t.id, t.group]));
  add(
    'Design tokens',
    withTwinIds(
      tokens.map((t) => tokenRow(tokens, t)),
      'tokenId',
      // "Small" spacing and a "Small" corner read apart by their kind.
      (r) => (r.mention.kind === 'token' ? (groupOf.get(r.mention.tokenId) ?? '') : '')
    )
  );

  // The open conversation's family ranks first among them, whatever matches best (#5174).
  const family = new Set<string>();
  if (opts.conversations?.length) add('Conversations', conversationRows(opts.conversations, opts.conversationId, family));
  const tier = (r: Omit<MentionOption, 'group'>) => (family.has(r.key) ? 0 : 1);
  // Inside a branch family its sibling and parent branches are what an author most likely means, so their group leads
  // the menu instead of sitting behind every other group (#5409).
  if (family.size) {
    const at = groups.findIndex((g) => g.group === 'Conversations');
    if (at > 0) groups.unshift(...groups.splice(at, 1));
  }

  const out: MentionOption[] = [];
  for (const { group, rows } of groups) {
    const ranked = rows.flatMap((r, i) => {
      const score = rank(q, r.label, r.detail);
      return score === null ? [] : [{ r, score, i }];
    });
    ranked.sort((a, b) => tier(a.r) - tier(b.r) || a.score - b.score || a.i - b.i);
    for (const { r } of ranked.slice(0, cap)) out.push({ ...r, group });
  }
  return out.slice(0, MAX_OPTIONS);
}

/** The message with the `@` being typed replaced by the chosen item's token and a space, and where the caret goes. */
export function insertMention(text: string, at: MentionQuery, mention: ChatMention): { text: string; caret: number } {
  const token = mentionToken(mention);
  const after = text.slice(at.end);
  const gap = /^\s/.test(after) ? '' : ' ';
  const next = `${text.slice(0, at.start)}${token}${gap}${after}`;
  return { text: next, caret: at.start + token.length + (gap ? 1 : /^\s/.test(after) ? 1 : 0) };
}

/**
 * The composer shows a draft's mentions by name (#4187): each token reads `@Pricing` in the box, while the draft it
 * keeps (and sends, queues and restores) holds the token with its IDs. Every edit of the box is read back onto the
 * draft: a mention the edit does not touch keeps its item, and one it cuts into becomes the plain words it showed.
 */

/** A mention as the box shows it: its name at `start`–`end` of the box's text, its token at `from`–`to` of the draft. */
export interface ShownMention {
  start: number;
  end: number;
  from: number;
  to: number;
  mention: ChatMention;
}

/** A draft as the box shows it. */
export interface ShownDraft {
  text: string;
  mentions: ShownMention[];
}

/** The box's text for a draft: each token as `@` and its name, so no kind or ID is ever in the box. */
export function shownDraft(draft: string): ShownDraft {
  let text = '';
  let at = 0;
  const mentions: ShownMention[] = [];
  for (const s of mentionSpans(draft)) {
    text += draft.slice(at, s.start);
    const start = text.length;
    text += `@${s.mention.label}`;
    mentions.push({ start, end: text.length, from: s.start, to: s.end, mention: s.mention });
    at = s.end;
  }
  return { text: text + draft.slice(at), mentions };
}

/** Where an offset in the box falls in the draft. One inside a mention's name is at the end of its token. */
export function draftOffset(shown: ShownDraft, offset: number): number {
  let shift = 0;
  for (const m of shown.mentions) {
    if (offset <= m.start) break;
    if (offset < m.end) return m.to;
    shift = m.to - m.end;
  }
  return offset + shift;
}

/** Where an offset in the draft falls in the box. One inside a token is at the end of its name. */
export function shownOffset(shown: ShownDraft, offset: number): number {
  let shift = 0;
  for (const m of shown.mentions) {
    if (offset <= m.from) break;
    if (offset < m.to) return m.end;
    shift = m.to - m.end;
  }
  return offset - shift;
}

/**
 * The draft for a stretch of the box (`draft` being the draft `shown` was made from): each mention wholly inside it as
 * its token, and any it cuts as the plain words that show. What a copy carries, and what an edit keeps either side of it.
 */
export function draftBetween(draft: string, shown: ShownDraft, start: number, end: number): string {
  let out = '';
  let at = start;
  for (const m of shown.mentions) {
    if (m.start < start || m.end > end) continue;
    out += shown.text.slice(at, m.start) + draft.slice(m.from, m.to);
    at = m.end;
  }
  return out + shown.text.slice(at, Math.max(at, end));
}

/** An edit whose words the composer knows: the stretch of the box it replaced, the words it shows there, and the draft for them. */
export interface KnownEdit {
  start: number;
  end: number;
  shown: string;
  draft: string;
}

/**
 * The draft once the box reads `next`, and where in it the edit ended. The edit is the stretch where the box changed:
 * exactly `known` when the box reads as that edit made it (a mention chosen from the menu, or one pasted), and
 * otherwise what differs between the two texts, ending no earlier than the caret, so a letter typed beside the same
 * letter lands on the side the author typed it. Mentions either side of it keep their items; one it cuts into is left
 * as the words it showed, plain, with no item.
 */
export function editedDraft(
  draft: string,
  next: string,
  opts: { caret?: number | null; known?: KnownEdit | null } = {}
): { draft: string; caret: number } {
  const shown = shownDraft(draft);
  const prev = shown.text;
  const k = opts.known;
  let start: number;
  let end: number;
  let words: string;
  // Checked first: a mention put over another of the same name leaves the box's text as it was.
  if (k && k.start >= 0 && k.start <= k.end && k.end <= prev.length && next === prev.slice(0, k.start) + k.shown + prev.slice(k.end)) {
    ({ start, end } = k);
    words = k.draft;
  } else if (prev === next) return { draft, caret: draftOffset(shown, opts.caret ?? next.length) };
  else {
    let tail = 0;
    const most = Math.min(prev.length, next.length);
    while (tail < most && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    if (typeof opts.caret === 'number') tail = Math.min(tail, Math.max(0, next.length - opts.caret));
    let head = 0;
    while (head < most - tail && prev[head] === next[head]) head++;
    start = head;
    end = prev.length - tail;
    words = next.slice(head, next.length - tail);
  }
  const before = draftBetween(draft, shown, 0, start) + words;
  return { draft: before + draftBetween(draft, shown, end, prev.length), caret: before.length };
}

/**
 * The stretch Backspace (`back`) or Delete removes whole from a caret at `caret` with nothing selected: the mention the
 * key would cut into, or null. A mention goes as one piece, never a letter at a time into a name that no longer names it.
 */
export function wholeMentionAt(shown: ShownDraft, caret: number, back: boolean): { start: number; end: number } | null {
  const m = shown.mentions.find((s) => (back ? caret > s.start && caret <= s.end : caret >= s.start && caret < s.end));
  return m ? { start: m.start, end: m.end } : null;
}

/**
 * The chips in the composer that open a popover when clicked (#4544): a design token's, to swap it for another of its
 * group, a component's, to attach its props, variants and slots, and a file's or code's (#4545), to preview what it names.
 */
export const chipOpens = (m: ChatMention): m is Extract<ChatMention, { kind: 'token' | 'component' | 'file' | 'code' }> =>
  m.kind === 'token' || m.kind === 'component' || m.kind === 'file' || m.kind === 'code';

/**
 * The chip a caret at `caret` of the box is on: one it is inside, else the one it is just after (where a click on a
 * chip's last letter, or the keys, leave it), else the one it is just before. Null when it is on none.
 */
export function mentionAtCaret(shown: ShownDraft, caret: number): ShownMention | null {
  return (
    shown.mentions.find((m) => caret > m.start && caret < m.end) ??
    shown.mentions.find((m) => caret === m.end) ??
    shown.mentions.find((m) => caret === m.start) ??
    null
  );
}

/** An edit of the box and the draft it leaves: the stretch of the box it replaces, and where the caret goes after it. */
export interface ChipEdit {
  edit: KnownEdit;
  /** The draft once the edit is made. */
  draft: string;
  /** Where the caret goes in the box after it. */
  caret: number;
}

/** The edit that swaps the chip `m` of the box for another item, in place: its token in the draft, its name in the box. */
export function swapMentionEdit(draft: string, m: ShownMention, next: ChatMention): ChipEdit {
  const token = mentionToken(next);
  const shown = `@${mentionLabel(next.label)}`;
  return {
    edit: { start: m.start, end: m.end, shown, draft: token },
    draft: draft.slice(0, m.from) + token + draft.slice(m.to),
    caret: m.start + shown.length
  };
}

/** A prop value, variant or slot attached to a component chip, as the words written after it. */
export type ChipAttachment =
  { kind: 'prop'; key: string; value: string } | { kind: 'variant'; key: string; value: string } | { kind: 'slot'; key: string };

/**
 * A string as an attachment quotes it: as JSON, so the AI reads exactly the words given, with an `@[` that could start
 * a mention's token escaped, so no value is ever read as an item it names.
 */
const quoted = (v: string) => JSON.stringify(v).replace(/@\[/g, '@\\u005b');

/** The words an attachment is written as after its chip: ` (prop "heading" = "Summer offers")`, ` (slot "actions")`. */
export function attachmentWords(a: ChipAttachment): string {
  return a.kind === 'slot' ? ` (slot ${quoted(a.key)})` : ` (${a.kind} ${quoted(a.key)} = ${quoted(a.value)})`;
}

/** One attachment already after a chip, as attachmentWords writes it. */
const ATTACHED = / \((?:prop|variant|slot) "(?:[^"\\\n]|\\.)*"(?: = "(?:[^"\\\n]|\\.)*")?\)/y;

/**
 * The edit that attaches words after the chip `m` of the box (`shown` being the box's text for the draft): after the
 * attachments already there, so they read in the order they were made.
 */
export function attachEdit(draft: string, shown: ShownDraft, m: ShownMention, words: string): ChipEdit {
  let at = m.to;
  for (;;) {
    ATTACHED.lastIndex = at;
    const hit = ATTACHED.exec(draft);
    // Never across another chip: attachments are plain words.
    if (!hit || shown.mentions.some((x) => x.from < at + hit[0].length && x.to > at)) break;
    at += hit[0].length;
  }
  const start = m.end + (at - m.to);
  return {
    edit: { start, end: start, shown: words, draft: words },
    draft: draft.slice(0, at) + words + draft.slice(at),
    caret: start + words.length
  };
}

/** What a component chip's popover lists: the component's props, variant options and slots, each by key and name. */
export interface ComponentDetails {
  name: string;
  props: Array<{ key: string; label: string; type: string }>;
  variants: Array<{ axis: string; axisLabel: string; option: string; label: string; isDefault: boolean }>;
  slots: Array<{ key: string; label: string }>;
}

/** The props, variant options and slots of one of the project's components, or null when it is no longer in the site. */
export function componentDetails(state: ProjectState, definitionId: string): ComponentDetails | null {
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : undefined;
  if (!def) return null;
  return {
    name: text(def.name, 'Untitled component'),
    props: Object.entries(def.properties ?? {}).flatMap(([key, p]) =>
      p ? [{ key, label: text(p.label, key), type: String(p.type) }] : []
    ),
    variants: axesOf(def).flatMap(([axis, a]) =>
      Object.entries(a.options).map(([option, o]) => ({
        axis,
        axisLabel: text(a.label, axis),
        option,
        label: text(o?.label, option),
        isDefault: option === a.default
      }))
    ),
    slots: Object.entries(def.slots ?? {}).flatMap(([key, sl]) => (sl ? [{ key, label: text(sl.label, key) }] : []))
  };
}

/** A chip popover's search shows once its list is longer than this (#4544). */
export const CHIP_SEARCH_FROM = 8;

/** The rows of a chip popover that match the words typed in its search: each word anywhere in a row's name or detail. */
export function filterChipRows<T extends { label: string; detail?: string }>(rows: T[], query: string): T[] {
  const q = words(query);
  if (!q.length) return rows;
  return rows.filter((r) => {
    const hay = `${fold(r.label)} ${fold(r.detail ?? '')}`;
    return q.every((w) => hay.includes(w));
  });
}
