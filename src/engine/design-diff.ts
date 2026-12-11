/**
 * The structural design diff of two design states (#5171, shared/design-diff.ts): their tokens as they resolve, their
 * pages, the sections of each page and the components placed in them, and the site's own component definitions.
 * Pure and deterministic: the same two sides always give the same diff, and no model is asked. A document both sides
 * share as one object (the same stored blob, read once) is never compared further.
 */
import type {
  ColorSchemeMode,
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  PageDoc,
  SiteDoc,
  ThemeLock,
  TokenDef,
  TokensDoc,
  TokenValue
} from '@shared/types';
import {
  DESIGN_DOMAINS,
  PROP_PREVIEWS,
  SWATCH_COLORS,
  SWATCH_FONTS,
  tokenDomain,
  type ComponentChange,
  type DefinitionChange,
  type DesignCounts,
  type DesignDiff,
  type DesignDomain,
  type DesignSwatch,
  type DesignSwatches,
  type PageChange,
  type PropChange,
  type SectionChange,
  type TokenChange
} from '@shared/design-diff';
import { sameValue } from '@shared/same';
import { followToken, linkOf } from '@shared/styles';
import { fontStackEntries, isGenericEntry, stackEntryName } from '@shared/fonts';
import { siteTheme, type OnTheme } from '@catalogue/index';
import { siteTokens } from './effective-tokens';
import { childLists } from './tree';

/**
 * One side of a comparison: the documents of a design state a diff reads. A document missing from the state is null
 * (no tokens document: the theme's own look). `themeTokens`: the theme's own tokens as the state stored them, in place
 * of the installed pack's. `sources`: each code component's source, by definition ID, as anything that differs when
 * the code does (its stored blob's hash will do).
 */
export interface DesignSide {
  site: SiteDoc | null;
  tokens: TokensDoc | null;
  themeLock?: ThemeLock | null;
  themeTokens?: readonly TokenDef[];
  pages: Readonly<Record<string, PageDoc>>;
  components: Readonly<Record<string, ComponentDefinition>>;
  sources?: Readonly<Record<string, string>>;
}

/** The colours a branch's swatches fill up with when it changed fewer than SWATCH_COLORS: its main ones, in this order. */
const MAIN_COLORS = ['color.brand', 'color.accent', 'color.background', 'color.text'];
/** The font families a branch's swatches name first, when it changed more than SWATCH_FONTS. */
const MAIN_FONTS = ['font.display', 'font.body'];
/** What a token shows that can't be followed starts with this. */
const MISSING = 'missing style ';

const EMPTY_TOKENS: TokensDoc = { schemaVersion: 0, overrides: {}, custom: [] };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Every token of a side, the theme's and the site's own, with the site's values, in one palette. */
export function tokensOf(side: DesignSide, scheme: 'light' | 'dark'): TokenDef[] {
  const doc = record(side.tokens) ? { ...EMPTY_TOKENS, ...side.tokens } : EMPTY_TOKENS;
  // A document damaged by hand is read as far as it can be: what it can't hold is none.
  const safe: TokensDoc = {
    ...doc,
    overrides: record(doc.overrides) ? doc.overrides : {},
    custom: Array.isArray(doc.custom) ? doc.custom.filter((t) => record(t) && typeof t.id === 'string') : []
  };
  const theme = Array.isArray(side.themeTokens) ? side.themeTokens : siteTheme(designTheme(side)).tokens;
  return siteTokens(str(side.site?.themeId), safe, scheme, theme);
}

/**
 * A side as far as the release of its theme goes: its theme's ID and its theme lock, whose release (#5351) its tokens
 * resolve against when it was stored without its theme's tokens.
 */
export function designTheme(side: { site?: { themeId?: unknown } | null; themeLock?: unknown }): OnTheme {
  const lock = record(side.themeLock) && record(side.themeLock.theme) ? (side.themeLock as OnTheme['themeLock']) : undefined;
  return { site: { themeId: str(side.site?.themeId) }, ...(lock ? { themeLock: lock } : {}) };
}

/** The digest of the release a side's lock names, '' for none. */
const releaseOf = (side: DesignSide) => str(designTheme(side).themeLock?.theme?.digest);

/** How a side gives its visitors colour palettes: absent is one palette. */
const schemeMode = (side: DesignSide): ColorSchemeMode => {
  const mode = side.tokens?.colorSchemeMode;
  return mode === 'system' || mode === 'toggle' ? mode : 'single';
};

/** The font family a stack names first, without its quotes: `'Inter Variable', sans-serif` is Inter Variable. */
function familyName(stack: unknown): string | null {
  if (typeof stack !== 'string') return null;
  const entries = fontStackEntries(stack);
  const named = entries.find((e) => !isGenericEntry(e)) ?? entries[0];
  return named ? stackEntryName(named) : null;
}

/** A token's value with its links followed (and a text style's font): what a side shows, or why it shows nothing. */
function resolved(tokens: TokenDef[], t: TokenDef): { value: unknown; family: string | null } {
  const v: unknown = followToken(tokens, t.id);
  if (v === undefined) {
    const to = linkOf(t.value, t.group);
    return { value: { unresolved: to ?? t.id }, family: null };
  }
  if (t.group === 'text' && record(v)) {
    const link = linkOf(v.family);
    const family = link ? followToken(tokens, link) : v.family;
    return { value: { ...v, family }, family: familyName(family) };
  }
  return { value: v, family: t.group === 'font' ? familyName(v) : null };
}

/**
 * Each colour's dark value on a side as it keeps it (#5437), its links followed, whatever palettes its visitors see:
 * what a dark palette turned on there shows, and what taking a style with its dark colour takes.
 */
export function keptDarkColours(side: DesignSide): Map<string, unknown> {
  const tokens = tokensOf(side, 'dark');
  return new Map(tokens.filter((t) => t.group === 'color').map((t) => [t.id, resolved(tokens, t).value]));
}

/** A resolved value as short text: CSS as it is, or a text style as `Family weight size/line-height`. */
function valueText(group: TokenDef['group'], v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  if (record(v) && typeof v.unresolved === 'string') return `${MISSING}${v.unresolved}`;
  if (group === 'text' && record(v)) {
    const family = familyName(v.family) ?? str(v.family);
    const parts = [family, v.weight, v.size && v.lineHeight ? `${str(v.size)}/${str(v.lineHeight)}` : v.size]
      .map((p) => (typeof p === 'string' || typeof p === 'number' ? String(p).trim() : ''))
      .filter(Boolean);
    const tracking = str(v.tracking).trim();
    if (tracking && tracking !== '0em') parts.push(tracking);
    if (typeof v.transform === 'string' && !['none', 'inherit'].includes(v.transform)) parts.push(v.transform);
    // OpenType features and variable axes are part of how the text looks: a change of them alone shows.
    for (const k of ['features', 'variations'] as const) {
      const set = str(v[k]).trim();
      if (set && set !== 'normal') parts.push(`${k} ${set}`);
    }
    return parts.join(' ');
  }
  return JSON.stringify(v as TokenValue) ?? '';
}

/**
 * The tokens whose resolved values differ, in one palette. For the dark palette, a side whose visitors never see one
 * shows its dark-mode visitors the light palette, so a dark palette turned on or off shows as the colours it changes.
 */
function tokenChanges(before: DesignSide, after: DesignSide, scheme: 'light' | 'dark'): TokenChange[] {
  const palette = (side: DesignSide) => (scheme === 'dark' && schemeMode(side) !== 'single' ? 'dark' : 'light');
  const a = tokensOf(before, palette(before));
  const b = tokensOf(after, palette(after));
  const byIdA = new Map(a.map((t) => [t.id, t]));
  const byIdB = new Map(b.map((t) => [t.id, t]));
  const ids = [...new Set([...byIdB.keys(), ...byIdA.keys()])];
  const out: TokenChange[] = [];
  for (const id of ids) {
    const ta = byIdA.get(id);
    const tb = byIdB.get(id);
    const group = (tb ?? ta)!.group;
    // Only colours have a dark palette.
    if (scheme === 'dark' && group !== 'color') continue;
    const ra = ta ? resolved(a, ta) : null;
    const rb = tb ? resolved(b, tb) : null;
    if (ra && rb && sameValue(ra.value, rb.value)) continue;
    const change: TokenChange = {
      id,
      label: (tb ?? ta)!.label || id,
      group,
      before: ra ? valueText(group, ra.value) : null,
      after: rb ? valueText(group, rb.value) : null
    };
    if (scheme === 'dark') change.scheme = 'dark';
    if (group === 'font' || group === 'text') {
      const fa = ra?.family ?? null;
      const fb = rb?.family ?? null;
      if (fa || fb) change.family = { before: fa, after: fb };
    }
    out.push(change);
  }
  return out;
}

/** A side's theme as ID and version, as its lock pins it, and its copy when the lock names one. */
function themeText(side: DesignSide): string {
  const id = str(side.site?.themeId);
  const lock = side.themeLock?.theme;
  const same = !!lock && lock.id === id;
  const version = same ? str(lock.version) : '';
  // A different copy under the same version is another theme: its digest tells them apart.
  const digest = same && str(lock.digest) ? `(${lock.digest!.slice(0, 12)})` : '';
  return [id, version, digest].filter(Boolean).join(' ');
}

/** A value of a component's property in short: words clipped, a list by its length, an object by what it says. */
export function propText(v: unknown): string {
  const clip = (s: string) => {
    const flat = s
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return flat.length > 48 ? `${flat.slice(0, 47)}…` : flat;
  };
  if (typeof v === 'string') return `"${clip(v)}"`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null) return 'none';
  if (Array.isArray(v)) return v.length === 1 ? '1 item' : `${v.length} items`;
  if (record(v)) {
    for (const k of ['label', 'text', 'title', 'alt', 'href', 'url', 'value', 'token', 'assetId']) {
      const s = v[k];
      if (typeof s === 'string' && s.trim()) return `${k === 'token' ? 'style ' : ''}${clip(s)}`;
    }
    const keys = Object.keys(v).length;
    return keys === 1 ? '1 field' : `${keys} fields`;
  }
  return '';
}

/** A page's node `id`, when the page holds one there: a document damaged by hand can name anything. */
function nodeAt(page: PageDoc, id: string): GraphNode | undefined {
  const n: unknown = Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
  return record(n) && typeof n.kind === 'string' && n.kind ? (n as unknown as GraphNode) : undefined;
}

/** A node's child lists, each a list of IDs: a list damaged by hand is none. */
function childIds(node: GraphNode): string[][] {
  return childLists(node).flatMap((l) => (Array.isArray(l.ids) ? [l.ids.filter((c) => typeof c === 'string')] : []));
}

/** A node's children as placed: each list by the slot it fills (none for a plain list), so a move between slots shows. */
function childShape(node: GraphNode): Array<[string, string[]]> {
  return childLists(node).map((l) => [l.slot ?? '', Array.isArray(l.ids) ? l.ids : []]);
}

/** A node's name as the layers panel shows it: its own, else its component's, else its kind. */
function nodeLabel(node: GraphNode, defs: DesignSide['components']): string {
  if (typeof node.name === 'string' && node.name.trim()) return node.name.trim();
  if (node.kind === 'instance') {
    const def = Object.hasOwn(defs, node.definitionId) ? defs[node.definitionId] : undefined;
    return def?.name || node.definitionId;
  }
  return node.kind === 'element' ? 'Section' : node.kind[0].toUpperCase() + node.kind.slice(1);
}

/** Every node ID under (and including) `rootId`, slots and all, each once, none already in `seen`. */
function subtree(page: PageDoc, rootId: string, seen = new Set<string>()): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = nodeAt(page, id);
    if (!node) return;
    out.push(id);
    for (const ids of childIds(node)) for (const c of ids) walk(c);
  };
  walk(rootId);
  return out;
}

/** The instance fields a component change reports on its own: everything else of the placement is its settings. */
const REPORTED = ['props', 'variants', 'overrides', 'itemOverrides', 'styles', 'definitionId', 'slots', 'startStyles'] as const;

/** A placement's own settings: its anchor, entrance, visibility conditions, data source and the rest. */
function settingsOf(node: InstanceNode): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...node };
  for (const k of REPORTED) delete rest[k];
  return rest;
}

/** The values of two records that differ, by key, each side in short (absent: not set there). */
function valueChanges(pa: Record<string, unknown>, pb: Record<string, unknown>): PropChange[] {
  const out: PropChange[] = [];
  for (const name of [...new Set([...Object.keys(pb), ...Object.keys(pa)])]) {
    const has = (p: Record<string, unknown>) => Object.hasOwn(p, name) && p[name] !== undefined;
    if (!has(pa) && !has(pb)) continue;
    if (has(pa) && has(pb) && sameValue(pa[name], pb[name])) continue;
    const change: PropChange = { name };
    if (has(pa)) change.before = propText(pa[name]);
    if (has(pb)) change.after = propText(pb[name]);
    out.push(change);
  }
  return out;
}

/**
 * A placement's properties and variant choices as an added (`side` after) or removed (`side` before) one shows them
 * (#5174): what it was set to, at most PROP_PREVIEWS properties.
 */
function placedWith(n: InstanceNode, side: 'before' | 'after'): Pick<ComponentChange, 'props' | 'moreProps' | 'variantChoices'> {
  const none = {};
  const props =
    side === 'after' ? valueChanges(none, record(n.props) ? n.props : none) : valueChanges(record(n.props) ? n.props : none, none);
  const choices =
    side === 'after'
      ? valueChanges(none, record(n.variants) ? n.variants : none)
      : valueChanges(record(n.variants) ? n.variants : none, none);
  return {
    ...(props.length ? { props: props.slice(0, PROP_PREVIEWS) } : {}),
    ...(props.length > PROP_PREVIEWS ? { moreProps: props.length - PROP_PREVIEWS } : {}),
    ...(choices.length ? { variantChoices: choices } : {})
  };
}

/** What differs between two placements of components with the same ID; null when nothing that is theirs does. */
function instanceChange(a: InstanceNode, b: InstanceNode, label: string): ComponentChange | null {
  const props = valueChanges(record(a.props) ? a.props : {}, record(b.props) ? b.props : {});
  const choices = valueChanges(record(a.variants) ? a.variants : {}, record(b.variants) ? b.variants : {});
  const variants = !sameValue(a.variants ?? {}, b.variants ?? {});
  const styles =
    !sameValue(a.overrides ?? {}, b.overrides ?? {}) ||
    !sameValue(a.itemOverrides ?? {}, b.itemOverrides ?? {}) ||
    !sameValue(a.styles ?? {}, b.styles ?? {});
  const settings = !sameValue(settingsOf(a), settingsOf(b));
  const replaced = a.definitionId !== b.definitionId;
  if (!props.length && !variants && !styles && !settings && !replaced) return null;
  const out: ComponentChange = { id: b.id, label, definitionId: b.definitionId, change: 'modified' };
  if (props.length) {
    out.props = props.slice(0, PROP_PREVIEWS);
    if (props.length > PROP_PREVIEWS) out.moreProps = props.length - PROP_PREVIEWS;
  }
  if (variants) out.variants = true;
  if (choices.length) out.variantChoices = choices;
  if (styles) out.styles = true;
  if (settings) out.settings = true;
  if (replaced) out.replaced = { from: a.definitionId };
  return out;
}

/** A node with what its place in the tree says (its children, its slots' contents) left out: what it is itself. */
function ownPart(node: GraphNode): unknown {
  const { children: _c, slots: _s, ...rest } = node as GraphNode & { children?: unknown; slots?: unknown };
  return rest;
}

/** A page's two sides as their sections reach them: which section holds each node, so a node that moved is followed. */
interface Reach {
  a: PageDoc;
  b: PageDoc;
  inA: Map<string, string>;
  inB: Map<string, string>;
  /** Each section's nodes, each node in the first section that reaches it. */
  nodesA: Map<string, string[]>;
  nodesB: Map<string, string[]>;
}

function reach(page: PageDoc, sections: string[]): { of: Map<string, string>; nodes: Map<string, string[]> } {
  const seen = new Set<string>();
  const of = new Map<string, string>();
  const nodes = new Map<string, string[]>();
  for (const s of sections) {
    const ids = subtree(page, s, seen);
    nodes.set(s, ids);
    for (const id of ids) of.set(id, s);
  }
  return { of, nodes };
}

/**
 * What changed inside section `rootId`: the components placed in it (added, removed, changed, or come from another
 * section), and how many of its other nodes changed. A node that moved here from another section is compared with
 * what it was there, and is reported here only; a node whose children were reordered or regrouped changed too.
 */
function sectionInside(r: Reach, rootId: string, before: DesignSide, after: DesignSide): { components: ComponentChange[]; edits: number } {
  const components: ComponentChange[] = [];
  let edits = 0;
  const added = (n: GraphNode) => {
    if (n.kind === 'instance')
      components.push({
        id: n.id,
        label: nodeLabel(n, after.components),
        definitionId: n.definitionId,
        change: 'added',
        ...placedWith(n, 'after')
      });
    else edits++;
  };
  const removed = (n: GraphNode) => {
    if (n.kind === 'instance')
      components.push({
        id: n.id,
        label: nodeLabel(n, before.components),
        definitionId: n.definitionId,
        change: 'removed',
        ...placedWith(n, 'before')
      });
    else edits++;
  };
  for (const id of r.nodesB.get(rootId) ?? []) {
    const nb = nodeAt(r.b, id)!;
    const from = r.inA.get(id);
    const na = from === undefined ? undefined : nodeAt(r.a, id);
    if (!na) {
      added(nb);
      continue;
    }
    const moved = from !== rootId;
    if (na === nb && !moved) continue;
    const regrouped = !sameValue(childShape(na), childShape(nb));
    if (na.kind === 'instance' && nb.kind === 'instance') {
      const label = nodeLabel(nb, after.components);
      const c = instanceChange(na, nb, label) ?? (moved ? { id, label, definitionId: nb.definitionId, change: 'modified' as const } : null);
      if (c) components.push(moved ? { ...c, moved: true } : c);
      // What its slots hold reordered or moved between slots is an edit of its own, whatever else changed.
      if (regrouped) edits++;
    } else if (na.kind !== nb.kind) {
      removed(na);
      added(nb);
    } else if (moved || regrouped || !sameValue(ownPart(na), ownPart(nb))) edits++;
  }
  for (const id of r.nodesA.get(rootId) ?? []) {
    // Still on the page in another section: reported there.
    if (r.inB.has(id)) continue;
    removed(nodeAt(r.a, id)!);
  }
  return { components, edits };
}

/**
 * The positions in `order` that keep their relative order with the most of the rest (a longest increasing run of
 * `order`'s values): the sections that stayed, so one section moved shows as one move, not as all the rest moving.
 */
export function steady(order: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(order.length).fill(-1);
  for (let i = 0; i < order.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[tails[mid]] < order[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/** A page's sections: its top-level node IDs that name nodes, each once. */
function sectionsOf(page: PageDoc): string[] {
  return [...new Set(page.rootIds.filter((id) => typeof id === 'string' && !!nodeAt(page, id)))];
}

/** What changed among the sections of a page, `a` and `b` being its two sides (an empty page for one that has none). */
function sectionChanges(a: PageDoc, b: PageDoc, before: DesignSide, after: DesignSide): SectionChange[] {
  const sa = sectionsOf(a);
  const sb = sectionsOf(b);
  const ra = reach(a, sa);
  const rb = reach(b, sb);
  const r: Reach = { a, b, inA: ra.of, inB: rb.of, nodesA: ra.nodes, nodesB: rb.nodes };
  const inA = new Set(sa);
  const inB = new Set(sb);
  const kept = sb.filter((id) => inA.has(id));
  const indexA = new Map(sa.map((id, i) => [id, i]));
  const stayed = steady(kept.map((id) => indexA.get(id)!));
  const movedIds = new Set(kept.filter((_, i) => !stayed.has(i)));
  const out: SectionChange[] = [];
  sb.forEach((id, index) => {
    const label = nodeLabel(nodeAt(b, id)!, after.components);
    const inside = sectionInside(r, id, before, after);
    if (!inA.has(id)) {
      // A new section is one change: what it holds is listed, its other nodes are part of it.
      out.push({ id, label, change: 'added', index, components: inside.components, edits: 0 });
      return;
    }
    const moved = movedIds.has(id);
    if (!moved && !inside.components.length && !inside.edits) return;
    out.push({ id, label, change: moved ? 'moved' : 'modified', index, components: inside.components, edits: inside.edits });
  });
  sa.forEach((id, index) => {
    if (inB.has(id)) return;
    const inside = sectionInside(r, id, before, after);
    out.push({
      id,
      label: nodeLabel(nodeAt(a, id)!, before.components),
      change: 'removed',
      index,
      components: inside.components,
      edits: 0
    });
  });
  return out;
}

/** A page document as far as a diff reads it: one damaged by hand is a page with no sections. */
function usablePage(p: PageDoc): PageDoc {
  return record(p) && record(p.nodes) && Array.isArray(p.rootIds) ? p : { ...p, nodes: {}, rootIds: [] };
}

/** The pages of a side in its page order, then any it doesn't order, by ID. */
function pageIds(side: DesignSide): string[] {
  const order = Array.isArray(side.site?.pageOrder) ? side.site.pageOrder : [];
  const listed = order.filter((id) => typeof id === 'string' && Object.hasOwn(side.pages, id));
  const rest = Object.keys(side.pages)
    .filter((id) => !listed.includes(id))
    .sort();
  return [...new Set([...listed, ...rest])];
}

function pageChanges(before: DesignSide, after: DesignSide): PageChange[] {
  const out: PageChange[] = [];
  const idsB = pageIds(after);
  const idsA = pageIds(before);
  const inB = new Set(idsB);
  for (const id of idsB) {
    const b = usablePage(after.pages[id]);
    if (!Object.hasOwn(before.pages, id)) {
      const empty = { ...b, nodes: {}, rootIds: [] } as PageDoc;
      out.push({ id, title: str(b.title), route: str(b.route), change: 'added', sections: sectionChanges(empty, b, before, after) });
      continue;
    }
    if (before.pages[id] === after.pages[id]) continue;
    const a = usablePage(before.pages[id]);
    const change: PageChange = { id, title: str(b.title), route: str(b.route), change: 'modified', sections: [] };
    if (str(a.title) !== str(b.title)) change.renamed = { from: str(a.title), to: str(b.title) };
    if (str(a.route) !== str(b.route)) change.rerouted = { from: str(a.route), to: str(b.route) };
    change.sections = sectionChanges(a, b, before, after);
    if (change.renamed || change.rerouted || change.sections.length) out.push(change);
  }
  for (const id of idsA) {
    if (inB.has(id)) continue;
    const a = usablePage(before.pages[id]);
    const empty = { ...a, nodes: {}, rootIds: [] } as PageDoc;
    out.push({ id, title: str(a.title), route: str(a.route), change: 'removed', sections: sectionChanges(a, empty, before, after) });
  }
  return out;
}

function definitionChanges(before: DesignSide, after: DesignSide): DefinitionChange[] {
  const out: DefinitionChange[] = [];
  const ids = [...new Set([...Object.keys(after.components), ...Object.keys(before.components)])].sort();
  const source = (side: DesignSide, id: string) => (side.sources && Object.hasOwn(side.sources, id) ? side.sources[id] : null);
  for (const id of ids) {
    const a = Object.hasOwn(before.components, id) ? before.components[id] : undefined;
    const b = Object.hasOwn(after.components, id) ? after.components[id] : undefined;
    const name = str((b ?? a)?.name) || id;
    if (!a) out.push({ id, name, change: 'added' });
    else if (!b) out.push({ id, name, change: 'removed' });
    else if ((a !== b && !sameValue(a, b)) || source(before, id) !== source(after, id)) out.push({ id, name, change: 'modified' });
  }
  return out;
}

/**
 * Every font token's family on both sides (#5174), changed or not: the pairing a branch moved to, its body font kept
 * beside a display font it changed. Only worked out when a family changed.
 */
function familiesOf(before: DesignSide, after: DesignSide): NonNullable<DesignDiff['fontFamilies']> {
  const a = tokensOf(before, 'light');
  const b = tokensOf(after, 'light');
  const byIdA = new Map(a.map((t) => [t.id, t]));
  const out: NonNullable<DesignDiff['fontFamilies']> = [];
  for (const tb of b) {
    if (tb.group !== 'font') continue;
    const ta = byIdA.get(tb.id);
    out.push({ id: tb.id, label: tb.label || tb.id, before: ta ? resolved(a, ta).family : null, after: resolved(b, tb).family });
  }
  for (const ta of a)
    if (ta.group === 'font' && !b.some((t) => t.id === ta.id))
      out.push({ id: ta.id, label: ta.label || ta.id, before: resolved(a, ta).family, after: null });
  return out;
}

/** The structural design diff of `before` (a branch's base, say) and `after` (its head). */
export function diffDesign(before: DesignSide, after: DesignSide): DesignDiff {
  const tokens = Object.fromEntries(DESIGN_DOMAINS.map((d) => [d, [] as TokenChange[]])) as Record<DesignDomain, TokenChange[]>;
  // Tokens are worked out only when what they come from differs: the same documents resolve alike. A side stored
  // without its theme's tokens resolves them from the release its lock names, so two releases differ (#5353).
  const sameTokens =
    before.tokens === after.tokens &&
    str(before.site?.themeId) === str(after.site?.themeId) &&
    (before.themeTokens ?? null) === (after.themeTokens ?? null) &&
    (!!before.themeTokens || releaseOf(before) === releaseOf(after));
  let fontFamilies: DesignDiff['fontFamilies'];
  if (!sameTokens) {
    for (const t of tokenChanges(before, after, 'light')) tokens[tokenDomain(t.group)].push(t);
    if (schemeMode(before) !== 'single' || schemeMode(after) !== 'single')
      for (const t of tokenChanges(before, after, 'dark')) tokens.color.push(t);
    if (tokens.typography.some((t) => t.family && t.family.before !== t.family.after)) fontFamilies = familiesOf(before, after);
  }
  const diff: DesignDiff = {
    tokens,
    ...(fontFamilies?.length ? { fontFamilies } : {}),
    pages: pageChanges(before, after),
    definitions: definitionChanges(before, after),
    counts: { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 }
  };
  const themeA = themeText(before);
  const themeB = themeText(after);
  if (themeA !== themeB) diff.theme = { before: themeA, after: themeB };
  const modeA = schemeMode(before);
  const modeB = schemeMode(after);
  if (modeA !== modeB) diff.colorScheme = { before: modeA, after: modeB };
  if (str(before.site?.globalCss) !== str(after.site?.globalCss)) diff.globalCss = true;
  diff.counts = countsOf(diff);
  return diff;
}

function countsOf(diff: DesignDiff): DesignCounts {
  const sections = diff.pages.flatMap((p) => p.sections);
  return {
    color: diff.tokens.color.length + (diff.colorScheme ? 1 : 0),
    typography: diff.tokens.typography.length,
    spacing: diff.tokens.spacing.length,
    shape: diff.tokens.shape.length,
    pages: diff.pages.length,
    sections: sections.length,
    components: sections.reduce((n, s) => n + s.components.length, 0) + diff.definitions.length
  };
}

/**
 * What a branch's row shows of `diff` at a glance, `after` being its head: the colours it changed (the light palette's
 * first), then its main colours, up to SWATCH_COLORS; and the font families it changed to, the display and body fonts
 * first, up to SWATCH_FONTS. A colour that can't be followed, or a font that only inherits, is never shown.
 */
export function designSwatches(diff: DesignDiff, after: DesignSide): DesignSwatches {
  const colors: DesignSwatch[] = [];
  const seen = new Set<string>();
  const add = (id: string, value: string | null, changed: boolean) => {
    const key = value?.trim().toLowerCase();
    if (!value || !key || key.startsWith(MISSING) || seen.has(key) || colors.length >= SWATCH_COLORS) return;
    seen.add(key);
    colors.push({ id, value, changed });
  };
  const changed = [...diff.tokens.color].sort((x, y) => (x.scheme ? 1 : 0) - (y.scheme ? 1 : 0));
  for (const t of changed) add(t.id, t.after, true);
  if (colors.length < SWATCH_COLORS) {
    const tokens = tokensOf(after, 'light');
    for (const id of MAIN_COLORS) {
      const t = tokens.find((x) => x.id === id);
      if (t) add(id, valueText('color', resolved(tokens, t).value), false);
    }
  }
  const typography = [...diff.tokens.typography].sort((x, y) => rank(x.id) - rank(y.id));
  const fonts: string[] = [];
  const fontKeys = new Set<string>();
  for (const t of typography) {
    const f = t.family?.after;
    const key = f?.toLowerCase();
    if (!f || !key || key === 'inherit' || key === t.family?.before?.toLowerCase() || fontKeys.has(key)) continue;
    if (fonts.length >= SWATCH_FONTS) break;
    fontKeys.add(key);
    fonts.push(f);
  }
  return { colors, fonts, counts: diff.counts };
}

const rank = (id: string) => {
  const i = MAIN_FONTS.indexOf(id);
  return i < 0 ? MAIN_FONTS.length : i;
};
