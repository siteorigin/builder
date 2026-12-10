import type { ChatMention, ChatMessage, Conversation } from '@shared/api';
import type { ComponentChange, DesignDiff, DesignDiffResult, PageChange, SectionChange, TokenChange } from '@shared/design-diff';
import { DESIGN_DOMAINS } from '@shared/design-diff';
import { plainMentions, withoutCode } from '@shared/chat-mentions';

/**
 * What a run is told of another conversation its request names with `@` (#5174): a design branch, by its lineage, the
 * last requests made in it since it was forked and what they came to, and what its design changed from where it was
 * forked, value by value (the structural diff of #5171). Worked out from the conversation and its two design states
 * alone, never by a model, and the same every time for the same inputs. Bounded: a request naming several branches
 * gets each in fewer rows, and a window too small for them gets them in short (`compact`), before anything else of the
 * request's context goes.
 */

export type ConversationMention = Extract<ChatMention, { kind: 'conversation' }>;

/**
 * A named conversation as main read it for the run: the conversation (null when it is no longer in the project), and
 * the comparison of its branch's design (null when it has no design state of its own to compare: one never forked).
 */
export interface BranchSource {
  conversation: Conversation | null;
  diff: DesignDiffResult | null;
}

/** How much of each branch a run is told: in full, or in short once the window has no room for that. */
export type DigestDetail = 'full' | 'compact';

/** Most rows of each kind one branch's digest holds at each level, from the most to the least. */
interface Level {
  tokens: number;
  sections: number;
  components: number;
  props: number;
  turns: number;
  excerpt: number;
  definitions: number;
  /** Names and labels beside the IDs: dropped in short, where the IDs and values say what changed. */
  labels: boolean;
}

const LEVELS: readonly Level[] = [
  { tokens: 12, sections: 6, components: 2, props: 3, turns: 2, excerpt: 160, definitions: 4, labels: true },
  { tokens: 8, sections: 4, components: 2, props: 2, turns: 1, excerpt: 120, definitions: 3, labels: true },
  { tokens: 6, sections: 3, components: 1, props: 1, turns: 0, excerpt: 0, definitions: 2, labels: false },
  { tokens: 3, sections: 2, components: 1, props: 1, turns: 0, excerpt: 0, definitions: 1, labels: false },
  { tokens: 2, sections: 1, components: 1, props: 0, turns: 0, excerpt: 0, definitions: 0, labels: false },
  { tokens: 0, sections: 0, components: 0, props: 0, turns: 0, excerpt: 0, definitions: 0, labels: false }
];
/** The first level a compact digest starts at. */
const COMPACT_LEVEL = 2;
/**
 * The most text every branch a message names is told in together, as JSON: about 1,400 tokens in full and 650 in
 * short, so a few branches still leave a 12K local window room for the page and the tools.
 */
export const DIGEST_CHARS: Record<DigestDetail, number> = { full: 5600, compact: 2600 };

const cut = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat
    .slice(0, max - 1)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()}…`;
};

/** A request's words as a digest quotes them: each mention by its name, code chips without their code. */
const words = (text: unknown, max: number): string => (typeof text === 'string' ? cut(plainMentions(withoutCode(text)), max) : '');

/**
 * The requests made in a conversation since it was forked (all of them, for one never forked), each with what its reply
 * came to: the last `n`, oldest first. None when the message it was forked after is not among its messages.
 */
function recentTurns(c: Conversation, n: number, max: number): Array<Record<string, unknown>> {
  if (n <= 0) return [];
  const messages: ChatMessage[] = Array.isArray(c.messages) ? c.messages : [];
  let from = 0;
  if (c.lineage) {
    const at = messages.findIndex((m) => m?.id === c.lineage!.throughMessageId);
    if (at < 0) return [];
    from = at + 1;
  }
  const turns: Array<Record<string, unknown>> = [];
  for (let i = from; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role !== 'user' || m.guest) continue;
    const request = words(m.text, max);
    if (!request) continue;
    const reply = messages[i + 1]?.role === 'assistant' ? messages[i + 1] : undefined;
    const outcome = reply ? words(reply.result?.summary || reply.text, max) : '';
    turns.push({ request, ...(outcome ? { outcome } : {}), ...(reply?.result?.status ? { status: reply.result.status } : {}) });
  }
  return turns.slice(-n);
}

/** A token's change, by its ID and both sides' values. */
function tokenRow(t: TokenChange, level: Level): Record<string, unknown> {
  return {
    id: t.id,
    ...(level.labels ? { label: t.label } : {}),
    ...(t.scheme ? { scheme: t.scheme } : {}),
    before: t.before,
    after: t.after
  };
}

/** The changes most telling of a design first: its fonts and colours, then the rest, each domain in the diff's order. */
function tokenRows(diff: DesignDiff): TokenChange[] {
  const all = DESIGN_DOMAINS.flatMap((d) => diff.tokens[d] ?? []);
  const rank = (t: TokenChange) => (t.group === 'font' ? 0 : t.group === 'color' ? 1 : t.group === 'text' ? 2 : 3);
  return all
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i)
    .map(({ t }) => t);
}

/** The font families its fonts and text styles changed between, each once: the pairing it moved to. */
function fontRows(diff: DesignDiff, level: Level): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const out: Array<Record<string, unknown>> = [];
  for (const t of diff.tokens.typography ?? []) {
    if (!t.family || t.family.before === t.family.after) continue;
    const key = `${t.family.before}\n${t.family.after}`;
    if (t.group === 'text' && seen.has(key)) continue;
    seen.add(key);
    out.push({ ...(level.labels ? { role: t.label } : {}), tokenId: t.id, before: t.family.before, after: t.family.after });
  }
  return out.slice(0, Math.max(level.tokens ? 4 : 2, 0));
}

/** What changed of a placed component: which it is, the properties that differ with both values, and the rest flagged. */
function componentFields(c: ComponentChange, level: Level): Record<string, unknown> {
  const props = (c.props ?? []).slice(0, level.props);
  return {
    definitionId: c.definitionId,
    ...(props.length ? { props: props.map((p) => ({ name: p.name, before: p.before ?? null, after: p.after ?? null })) } : {}),
    ...(c.variants ? { variants: true } : {}),
    ...(c.moved ? { moved: true } : {}),
    ...(c.replaced ? { replaced: c.replaced } : {})
  };
}

/**
 * A section's change, with the components changed in it. A section that is one placed component (most are) is told as
 * that component, its ID once.
 */
function sectionRow(page: PageChange, s: SectionChange, level: Level): Record<string, unknown> {
  const own = s.components.find((c) => c.id === s.id);
  const inner = s.components.filter((c) => c !== own);
  const shown = inner.slice(0, level.components);
  return {
    pageId: page.id,
    route: page.route,
    id: s.id,
    ...(level.labels ? { label: s.label } : {}),
    change: s.change,
    index: s.index,
    ...(own ? componentFields(own, level) : {}),
    ...(shown.length
      ? {
          components: shown.map((c) => ({
            id: c.id,
            ...(level.labels ? { label: c.label } : {}),
            change: c.change,
            ...componentFields(c, level)
          }))
        }
      : {}),
    ...(inner.length > shown.length ? { moreComponents: inner.length - shown.length } : {}),
    ...(s.edits ? { otherEdits: s.edits } : {})
  };
}

/** What a branch's design changed, at `level`: concrete values first, with how many rows of each kind were left out. */
function designOf(result: DesignDiffResult | null, level: Level): Record<string, unknown> {
  if (!result) return { compared: false, why: 'it has no design of its own to compare: it was never forked' };
  if (!result.ok)
    return {
      compared: false,
      why:
        result.unavailable === 'state-missing'
          ? 'the design state it was forked at is no longer in History'
          : 'its design states could not be read'
    };
  const diff = result.diff;
  const tokens = tokenRows(diff);
  const shownTokens = tokens.slice(0, level.tokens);
  const sections = diff.pages.flatMap((p) => p.sections.map((s) => ({ p, s })));
  const shownSections = sections.slice(0, level.sections);
  const pages = diff.pages.filter((p) => p.change !== 'modified' || p.renamed || p.rerouted);
  const definitions = diff.definitions.slice(0, level.definitions);
  const fonts = fontRows(diff, level);
  const omitted = {
    ...(tokens.length > shownTokens.length ? { tokens: tokens.length - shownTokens.length } : {}),
    ...(sections.length > shownSections.length ? { sections: sections.length - shownSections.length } : {}),
    ...(diff.definitions.length > definitions.length ? { components: diff.definitions.length - definitions.length } : {})
  };
  const changed = Object.values(diff.counts).some((n) => n > 0) || !!diff.theme || diff.definitions.length > 0;
  return {
    compared: true,
    ...(changed ? {} : { unchanged: true }),
    ...(diff.theme ? { theme: diff.theme } : {}),
    ...(diff.colorScheme ? { colorScheme: diff.colorScheme } : {}),
    ...(fonts.length ? { fonts } : {}),
    ...(shownTokens.length ? { tokens: shownTokens.map((t) => tokenRow(t, level)) } : {}),
    ...(pages.length && level.sections
      ? {
          pages: pages.slice(0, level.sections).map((p) => ({
            id: p.id,
            route: p.route,
            change: p.change,
            ...(level.labels ? { title: p.title } : {}),
            ...(p.renamed ? { renamed: p.renamed } : {}),
            ...(p.rerouted ? { rerouted: p.rerouted } : {})
          }))
        }
      : {}),
    ...(shownSections.length ? { sections: shownSections.map(({ p, s }) => sectionRow(p, s, level)) } : {}),
    ...(definitions.length
      ? { definitions: definitions.map((d) => ({ id: d.id, ...(level.labels ? { name: d.name } : {}), change: d.change })) }
      : {}),
    // Only the kinds it changed.
    counts: Object.fromEntries(Object.entries(diff.counts).filter(([, n]) => n > 0)),
    ...(Object.keys(omitted).length ? { omitted } : {})
  };
}

/** One branch's digest at `level`. */
function digestAt(
  m: ConversationMention,
  source: BranchSource | undefined,
  level: Level,
  currentId: string | null
): Record<string, unknown> {
  if (m.conversationId === currentId)
    return { kind: m.kind, conversationId: m.conversationId, name: m.label, current: true, note: 'the conversation this request is in' };
  const c = source?.conversation;
  if (!c) return { kind: m.kind, conversationId: m.conversationId, name: m.label, removed: true };
  const lineage = c.lineage
    ? {
        forkedFrom: { conversationId: c.lineage.parentId, title: c.lineage.parentTitle },
        atTurn: c.lineage.turnNumber,
        rootId: c.lineage.rootId
      }
    : null;
  const turns = recentTurns(c, level.turns, level.excerpt);
  return {
    kind: m.kind,
    conversationId: c.id,
    title: c.title,
    ...(lineage ? { lineage } : { lineage: 'not forked: a conversation of its own' }),
    ...(turns.length ? { recent: turns } : {}),
    design: designOf(source?.diff ?? null, level)
  };
}

/**
 * Every conversation a message names, as the run is told them (#5174): each at the most detail that keeps all of them
 * within DIGEST_CHARS together, the same level for every branch, so none is told in more detail than another. In
 * short (`compact`) from the start once the window has no room for them in full. A conversation no longer in the
 * project is `removed`, and the one the request is in is only named, so neither fails the run.
 */
export function conversationDigests(
  mentions: ConversationMention[],
  sources: ReadonlyMap<string, BranchSource>,
  opts: { detail: DigestDetail; currentId?: string | null }
): Map<string, Record<string, unknown>> {
  const start = opts.detail === 'compact' ? COMPACT_LEVEL : 0;
  let out = new Map<string, Record<string, unknown>>();
  for (let i = start; i < LEVELS.length; i++) {
    out = new Map(mentions.map((m) => [m.conversationId, digestAt(m, sources.get(m.conversationId), LEVELS[i], opts.currentId ?? null)]));
    if (JSON.stringify([...out.values()]).length <= DIGEST_CHARS[opts.detail]) break;
  }
  return out;
}

/** The conversations a request's mentions name, each once. */
export const conversationMentions = (mentions: ChatMention[] | undefined): ConversationMention[] =>
  (mentions ?? []).filter((m): m is ConversationMention => m.kind === 'conversation');
