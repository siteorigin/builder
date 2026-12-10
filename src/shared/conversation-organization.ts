/**
 * How the author organizes their AI conversations (#4546): named sections, the order of the threads in each, which are
 * pinned and which archived. Kept per project beside the conversations (never inside them, so a request saving its
 * thread never races it), and arranged here into the groups the conversation manager and the history menu list.
 */
import type { ConversationSummary } from './api';
import { matchConversation, type ConversationMatch } from './conversations';

interface ConversationSection {
  id: string;
  name: string;
  /** Folded away: its header shows, its conversations don't, unless a search or filter is narrowing the list. */
  collapsed?: boolean;
  /** Its conversations, in the order the author put them. */
  ids: string[];
}

export interface ConversationOrganization {
  /** The author's sections, in their order. */
  sections: ConversationSection[];
  /**
   * The order of the conversations in no section, once the author has put any of them in order. A conversation in no
   * section and not listed here (a new one, or one continued since) comes first, newest first.
   */
  inbox: string[];
  /** Pinned conversations: each stays at the top of its group. */
  pinned: string[];
  /** Archived conversations: hidden unless Show archived is on. */
  archived: string[];
}

export const EMPTY_ORGANIZATION: ConversationOrganization = { sections: [], inbox: [], pinned: [], archived: [] };

/** The longest name a section takes. */
export const SECTION_NAME_MAX = 60;
/** The most sections a project keeps: more than anyone sorts by hand, few enough to keep the file small. */
export const SECTIONS_MAX = 100;
/** The most conversation IDs any one list keeps: far more than a project has, so a broken file can't grow without end. */
const IDS_MAX = 20_000;

const CONVERSATION_ID = /^c_[a-z0-9]+$/;
const SECTION_ID = /^s_[a-z0-9]+$/;

/** A section name the author typed, on one line, or null when nothing is left of it or it is too long. */
export function cleanSectionName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!t || Array.from(t).length > SECTION_NAME_MAX) return null;
  return t;
}

const idList = (raw: unknown, taken?: Set<string>): string[] => {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (typeof id !== 'string' || !CONVERSATION_ID.test(id) || seen.has(id) || taken?.has(id)) continue;
    seen.add(id);
    taken?.add(id);
    out.push(id);
    if (out.length >= IDS_MAX) break;
  }
  return out;
};

/**
 * An organization as stored, made whole: unknown fields dropped, every ID well formed and listed once, each
 * conversation in at most one section (the first that lists it), and in the inbox only when it is in no section.
 */
export function normalizeOrganization(raw: unknown): ConversationOrganization {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const placed = new Set<string>();
  const sectionIds = new Set<string>();
  const sections: ConversationSection[] = [];
  for (const s of Array.isArray(r.sections) ? r.sections : []) {
    if (sections.length >= SECTIONS_MAX) break;
    if (!s || typeof s !== 'object') continue;
    const { id, name, collapsed, ids } = s as Record<string, unknown>;
    const clean = cleanSectionName(name);
    if (typeof id !== 'string' || !SECTION_ID.test(id) || sectionIds.has(id) || !clean) continue;
    sectionIds.add(id);
    sections.push({ id, name: clean, ids: idList(ids, placed), ...(collapsed === true ? { collapsed: true } : {}) });
  }
  return { sections, inbox: idList(r.inbox, placed), pinned: idList(r.pinned), archived: idList(r.archived) };
}

/** The same organization with only the conversations in `known`: a deleted one leaves every list. */
export function pruneOrganization(org: ConversationOrganization, known: Iterable<string>): ConversationOrganization {
  const keep = new Set(known);
  const only = (ids: string[]) => ids.filter((id) => keep.has(id));
  return {
    sections: org.sections.map((s) => ({ ...s, ids: only(s.ids) })),
    inbox: only(org.inbox),
    pinned: only(org.pinned),
    archived: only(org.archived)
  };
}

/** The section conversation `id` is in, or null for none. */
export function sectionOf(org: ConversationOrganization, id: string): string | null {
  return org.sections.find((s) => s.ids.includes(id))?.id ?? null;
}

/** What narrows the list: a search, and the Unread, Pinned and Show archived filters. */
export interface ConversationFilters {
  query?: string;
  unreadOnly?: boolean;
  pinnedOnly?: boolean;
  showArchived?: boolean;
}

/** Whether anything narrows the list beyond hiding the archived: moving conversations by hand waits while it does. */
export const narrowing = (f: ConversationFilters) => !!f.query?.trim() || !!f.unreadOnly || !!f.pinnedOnly;

export interface ArrangedRow {
  c: ConversationSummary;
  match: ConversationMatch | null;
  pinned: boolean;
  archived: boolean;
  unread: boolean;
  /** How far under the conversation it was forked from it is listed (#5173): absent for one listed at the top. */
  depth?: number;
}

export interface ArrangedGroup {
  /** The section's ID, or null for the conversations in no section. */
  id: string | null;
  name: string;
  /** Folded away now: always false while a search or filter narrows the list. */
  collapsed: boolean;
  /** Its conversations as listed now, after the filters. */
  rows: ArrangedRow[];
  /** How many conversations are in it, archived ones aside unless Show archived is on, before the search and filters. */
  total: number;
}

/**
 * Every conversation of group `section` (null: those in no section) in the order the list shows them, archived ones
 * included: the author's order, pinned ones first. In no section, the ones not yet put in order come first, newest
 * first (`list` is newest first).
 */
export function groupOrder(org: ConversationOrganization, list: ConversationSummary[], section: string | null): string[] {
  const listed = new Set(list.map((c) => c.id));
  let ids: string[];
  if (section !== null) ids = (org.sections.find((s) => s.id === section)?.ids ?? []).filter((id) => listed.has(id));
  else {
    const inSection = new Set(org.sections.flatMap((s) => s.ids));
    const ordered = new Set(org.inbox);
    const fresh = list.map((c) => c.id).filter((id) => !inSection.has(id) && !ordered.has(id));
    ids = [...fresh, ...org.inbox.filter((id) => listed.has(id) && !inSection.has(id))];
  }
  const pinned = new Set(org.pinned);
  return [...ids.filter((id) => pinned.has(id)), ...ids.filter((id) => !pinned.has(id))];
}

/** The name the conversations in no section are listed under, once there are sections. */
export const UNSECTIONED = 'Other conversations';

/**
 * The conversations as the list shows them: each section in its order, then those in no section; within each, pinned
 * first, then the author's order. The filters narrow every group; archived ones show only with Show archived on.
 */
export function arrange(
  list: ConversationSummary[],
  org: ConversationOrganization,
  filters: ConversationFilters = {},
  unread: ReadonlySet<string> = new Set()
): ArrangedGroup[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  const pinned = new Set(org.pinned);
  const archived = new Set(org.archived);
  const query = filters.query?.trim() ?? '';
  const narrowed = narrowing(filters);
  const group = (id: string | null, name: string, collapsed: boolean): ArrangedGroup => {
    const rows: ArrangedRow[] = [];
    let total = 0;
    for (const cid of groupOrder(org, list, id)) {
      const c = byId.get(cid)!;
      const row = { c, match: null, pinned: pinned.has(cid), archived: archived.has(cid), unread: unread.has(cid) };
      if (row.archived && !filters.showArchived) continue;
      total++;
      if (filters.unreadOnly && !row.unread) continue;
      if (filters.pinnedOnly && !row.pinned) continue;
      if (query) {
        const match = matchConversation(c, query);
        if (!match) continue;
        rows.push({ ...row, match });
      } else rows.push(row);
    }
    return { id, name, collapsed: collapsed && !narrowed, rows: byFamily(rows), total };
  };
  return [...org.sections.map((s) => group(s.id, s.name, !!s.collapsed)), group(null, UNSECTIONED, false)];
}

/**
 * The rows of one group with each fork listed under its nearest relative listed beside it (#5173: its parent, else an
 * ancestor), at its depth, so a family reads together. Pinned ones stay first; otherwise the author's order holds,
 * among the conversations at the top and among each one's branches alike. Rows of no family are as they were.
 */
export function byFamily(rows: ArrangedRow[]): ArrangedRow[] {
  const out: ArrangedRow[] = [];
  for (const part of [rows.filter((r) => r.pinned), rows.filter((r) => !r.pinned)]) {
    const ids = new Set(part.map((r) => r.c.id));
    const under = (r: ArrangedRow): string | null => {
      const l = r.c.lineage;
      if (!l) return null;
      for (const id of [l.parentId, ...(Array.isArray(l.ancestorIds) ? l.ancestorIds : [])]) if (id !== r.c.id && ids.has(id)) return id;
      return null;
    };
    const kids = new Map<string | null, ArrangedRow[]>();
    for (const r of part) {
      const p = under(r);
      kids.set(p, [...(kids.get(p) ?? []), r]);
    }
    const seen = new Set<string>();
    const walk = (r: ArrangedRow, depth: number) => {
      if (seen.has(r.c.id)) return;
      seen.add(r.c.id);
      out.push(depth ? { ...r, depth } : r);
      for (const k of kids.get(r.c.id) ?? []) walk(k, depth + 1);
    };
    for (const r of kids.get(null) ?? []) walk(r, 0);
    // A lineage that loops leaves its rows unreached: each is listed where it was.
    for (const r of part) walk(r, 0);
  }
  return out;
}

/** The conversations the list shows now, in its order: none from a folded section. */
export function visibleIds(groups: ArrangedGroup[]): string[] {
  return groups.flatMap((g) => (g.collapsed ? [] : g.rows.map((r) => r.c.id)));
}

/**
 * The conversation `delta` steps from `current` among those listed now, wrapping at either end: the first (or, going
 * back, the last) when `current` isn't listed. Null when none is.
 */
export function cycleFrom(ids: string[], current: string | null | undefined, delta: 1 | -1): string | null {
  if (!ids.length) return null;
  const at = current ? ids.indexOf(current) : -1;
  if (at < 0) return delta > 0 ? ids[0] : ids[ids.length - 1];
  return ids[(at + delta + ids.length) % ids.length];
}

/** The organization with group `section` holding exactly `ids`, in that order (null: the conversations in no section). */
function withGroup(org: ConversationOrganization, section: string | null, ids: string[]): ConversationOrganization {
  const moving = new Set(ids);
  const sections = org.sections.map((s) =>
    s.id === section ? { ...s, ids: [...ids] } : { ...s, ids: s.ids.filter((id) => !moving.has(id)) }
  );
  return { ...org, sections, inbox: section === null ? [...ids] : org.inbox.filter((id) => !moving.has(id)) };
}

/** A conversation of a group as the list shows it, families together (#5173): how deep, and whether pinned. */
interface FamilyRow {
  id: string;
  depth: number;
  pinned: boolean;
}

/** The rows `ids` (a group's, in some order) as the list would show them, each fork under its relative (#5173). */
function familyRows(org: ConversationOrganization, list: ConversationSummary[], ids: string[]): FamilyRow[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  const pinned = new Set(org.pinned);
  const rows = ids.flatMap((id) => {
    const c = byId.get(id);
    return c ? [{ c, match: null, pinned: pinned.has(id), archived: false, unread: false }] : [];
  });
  return byFamily(rows).map((r) => ({ id: r.c.id, depth: r.depth ?? 0, pinned: r.pinned }));
}

/**
 * `shown`, a group's listed conversations in a new order, with the ones not listed (`hidden`, archived and not shown)
 * put back where they were: each before the listed one it came before in `before`, the group's order now (at the end,
 * the ones after every listed one).
 */
function withHidden(before: string[], shown: string[], hidden: ReadonlySet<string>): string[] {
  const ahead = new Map<string | null, string[]>();
  let waiting: string[] = [];
  for (const id of before) {
    if (hidden.has(id)) waiting.push(id);
    else if (waiting.length) {
      ahead.set(id, waiting);
      waiting = [];
    }
  }
  return [...shown.flatMap((id) => [...(ahead.get(id) ?? []), id]), ...waiting];
}

/**
 * The branches of `family` (a moving conversation and its listed branches, in group `from`) that aren't listed
 * (`hidden`): they go with it to another group, so its archived branches are still under it when shown again.
 */
function hiddenBranches(
  org: ConversationOrganization,
  list: ConversationSummary[],
  from: string | null,
  family: string[],
  hidden: ReadonlySet<string>
): string[] {
  if (!hidden.size) return [];
  const all = familyRows(org, list, groupOrder(org, list, from));
  const at = all.findIndex((r) => r.id === family[0]);
  return at < 0 ? [] : all.slice(at + 1, familyEnd(all, at)).flatMap((r) => (hidden.has(r.id) ? [r.id] : []));
}

/** `ids` with `extra` put in right after `after` (at the end when it isn't there). */
function insertAfter(ids: string[], after: string, extra: string[]): string[] {
  if (!extra.length) return ids;
  const at = ids.indexOf(after);
  return at < 0 ? [...ids, ...extra] : [...ids.slice(0, at + 1), ...extra, ...ids.slice(at + 1)];
}

/** Where the family of row `at` ends: the row after its last branch. */
function familyEnd(rows: FamilyRow[], at: number): number {
  let end = at + 1;
  while (end < rows.length && rows[end].depth > rows[at].depth) end++;
  return end;
}

/**
 * Conversation `id` moved into group `to` (null: no section), before conversation `before` there (null: at its end),
 * with its branches (#5173). Pin order holds: a pinned conversation stays among the pinned at the top, an unpinned one
 * below them, so a drop across that line lands at its edge. Null when nothing would change, or when it would not show
 * where it was dropped: inside its own family, or a branch taken from among its parent's other branches, since a fork
 * is always listed under the conversation it was forked from.
 */
export function placeConversation(
  org: ConversationOrganization,
  list: ConversationSummary[],
  id: string,
  to: string | null,
  before: string | null,
  hidden: ReadonlySet<string> = new Set()
): ConversationOrganization | null {
  if (!list.some((c) => c.id === id)) return null;
  if (to !== null && !org.sections.some((s) => s.id === to)) return null;
  const from = sectionOf(org, id);
  // Worked out among the rows listed, families as they show (`hidden` ones put back after, where they were).
  const listed = (group: string | null) => groupOrder(org, list, group).filter((x) => x === id || !hidden.has(x));
  const source = familyRows(org, list, listed(from));
  const at = source.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const family = source.slice(at, familyEnd(source, at)).map((r) => r.id);
  const moving = new Set(family);
  // Dropped onto itself or among its own branches: it stays where it was.
  if (before !== null && moving.has(before)) return null;
  const now = familyRows(org, list, listed(to)).map((r) => r.id);
  const order = now.filter((x) => !moving.has(x));
  const index = before === null ? order.length : order.indexOf(before);
  if (index < 0) return null;
  order.splice(index, 0, ...family);
  const pinned = new Set(org.pinned);
  const next = [...order.filter((x) => pinned.has(x)), ...order.filter((x) => !pinned.has(x))];
  if (from === to && next.join() === now.join()) return null;
  // Shown somewhere else than where it was dropped (a branch away from its parent's, or a conversation between a parent
  // and its branches): no move at all rather than one that seems not to happen.
  if (
    familyRows(org, list, next)
      .map((r) => r.id)
      .join() !== next.join()
  )
    return null;
  const placed = withHidden(groupOrder(org, list, to), next, hidden);
  return withGroup(org, to, from === to ? placed : insertAfter(placed, family.at(-1)!, hiddenBranches(org, list, from, family, hidden)));
}

/**
 * Conversation `id` moved one place up (-1) or down (1) among those listed (`hidden` ones, archived and not shown, are
 * passed over), as Alt+Up and Alt+Down move it, with its branches (#5173): past the next conversation at its level
 * pinned as it is (a branch, past the next of its parent's branches), or, at the edge of its group, into the group
 * before or after, at that edge. A branch stays under the conversation it was forked from: null when it is the first
 * or last there, as when nothing can go further. `to` is the group it ends in.
 */
export function stepConversation(
  org: ConversationOrganization,
  list: ConversationSummary[],
  id: string,
  delta: 1 | -1,
  hidden: ReadonlySet<string> = new Set()
): { org: ConversationOrganization; to: string | null } | null {
  if (!list.some((c) => c.id === id)) return null;
  const pinned = new Set(org.pinned);
  const isPinned = pinned.has(id);
  const from = sectionOf(org, id);
  // Worked out among the rows listed, families as they show (`hidden` ones put back after, where they were).
  const listed = (group: string | null) => groupOrder(org, list, group).filter((x) => x === id || !hidden.has(x));
  const rows = familyRows(org, list, listed(from));
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const depth = rows[at].depth;
  const end = familyEnd(rows, at);
  const family = rows.slice(at, end).map((r) => r.id);
  // The next conversation at its level, branches of others passed over; none past the end of its parent's family.
  let n = -1;
  for (let i = delta < 0 ? at - 1 : end; i >= 0 && i < rows.length; i += delta) {
    if (rows[i].depth < depth) break;
    if (rows[i].depth > depth) continue;
    n = i;
    break;
  }
  if (n >= 0 && rows[n].pinned === isPinned) {
    // Past the neighbour and its branches: before it going up, after them going down.
    const ids = rows.map((r) => r.id);
    const rest = ids.filter((x) => !family.includes(x));
    const anchor = delta < 0 ? ids[n] : ids[familyEnd(rows, n) - 1];
    const k = rest.indexOf(anchor);
    rest.splice(delta < 0 ? k : k + 1, 0, ...family);
    return { org: withGroup(org, from, withHidden(groupOrder(org, list, from), rest, hidden)), to: from };
  }
  if (depth > 0) return null;
  // Into the group before or after: the sections in their order, then the conversations in no section.
  const groups: Array<string | null> = [...org.sections.map((s) => s.id), null];
  const to = groups[groups.indexOf(from) + delta];
  if (to === undefined) return null;
  const target = familyRows(org, list, listed(to))
    .map((r) => r.id)
    .filter((x) => !family.includes(x));
  const pins = target.filter((x) => pinned.has(x));
  const rest = target.filter((x) => !pinned.has(x));
  // Going up it lands at the bottom of its kind there; going down, at the top.
  const mine = isPinned ? pins : rest;
  if (delta < 0) mine.push(...family);
  else mine.unshift(...family);
  const placed = withHidden(groupOrder(org, list, to), [...pins, ...rest], hidden);
  const carried = insertAfter(placed, family.at(-1)!, hiddenBranches(org, list, from, family, hidden));
  return { org: withGroup(org, to, carried), to };
}

/** The organization with conversation `id` pinned or not. */
export function withPinned(org: ConversationOrganization, id: string, on: boolean): ConversationOrganization {
  const pinned = org.pinned.filter((x) => x !== id);
  return { ...org, pinned: on ? [...pinned, id] : pinned };
}

/** The organization with conversation `id` archived or not. */
export function withArchived(org: ConversationOrganization, id: string, on: boolean): ConversationOrganization {
  const archived = org.archived.filter((x) => x !== id);
  return { ...org, archived: on ? [...archived, id] : archived };
}

/** A new, empty section named `name` at the end, with the ID it was given. */
export function addSection(org: ConversationOrganization, name: string, id: string): ConversationOrganization {
  return { ...org, sections: [...org.sections, { id, name, ids: [] }] };
}

export function renameSection(org: ConversationOrganization, id: string, name: string): ConversationOrganization {
  return { ...org, sections: org.sections.map((s) => (s.id === id ? { ...s, name } : s)) };
}

export function collapseSection(org: ConversationOrganization, id: string, collapsed: boolean): ConversationOrganization {
  return {
    ...org,
    sections: org.sections.map((s) => {
      if (s.id !== id) return s;
      const { collapsed: _was, ...rest } = s;
      return collapsed ? { ...rest, collapsed: true } : rest;
    })
  };
}

/** Section `id` moved one place up (-1) or down (1) among the sections; null at either end. */
export function stepSection(org: ConversationOrganization, id: string, delta: 1 | -1): ConversationOrganization | null {
  const at = org.sections.findIndex((s) => s.id === id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= org.sections.length) return null;
  const sections = [...org.sections];
  [sections[at], sections[to]] = [sections[to], sections[at]];
  return { ...org, sections };
}

/**
 * Section `id` removed. Its conversations stay, in no section: listed first among those, as conversations not yet put
 * in order are.
 */
export function removeSection(org: ConversationOrganization, id: string): ConversationOrganization {
  return { ...org, sections: org.sections.filter((s) => s.id !== id) };
}
