/**
 * The structural design diff of two design states (#5171, shared/design-diff.ts): their tokens as they resolve, their
 * pages, the sections of each page and the components placed in them, and the site's own component definitions.
 * Pure and deterministic: the same two sides always give the same diff, and no model is asked. A document both sides
 * share as one object (the same stored blob, read once) is never compared further.
 */
import type {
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
import { siteTokens } from './effective-tokens';
import { childLists } from './tree';

/**
 * One side of a comparison: the documents of a design state a diff reads. A document missing from the state is null
 * (no tokens document: the theme's own look). `sources`: each code component's source, by definition ID, as anything
 * that differs when the code does (its stored blob's hash will do).
 */
export interface DesignSide {
  site: SiteDoc | null;
  tokens: TokensDoc | null;
  themeLock?: ThemeLock | null;
  pages: Readonly<Record<string, PageDoc>>;
  components: Readonly<Record<string, ComponentDefinition>>;
  sources?: Readonly<Record<string, string>>;
}

/** The colours a branch's swatches fill up with when it changed fewer than SWATCH_COLORS: its main ones, in this order. */
const MAIN_COLORS = ['color.brand', 'color.accent', 'color.background', 'color.text'];
/** The font families a branch's swatches name first, when it changed more than SWATCH_FONTS. */
const MAIN_FONTS = ['font.display', 'font.body'];

const EMPTY_TOKENS: TokensDoc = { schemaVersion: 0, overrides: {}, custom: [] };

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every token of a side, the theme's and the site's own, with the site's values, in one palette. */
function tokensOf(side: DesignSide, scheme: 'light' | 'dark'): TokenDef[] {
  const doc = record(side.tokens) ? { ...EMPTY_TOKENS, ...side.tokens } : EMPTY_TOKENS;
  // A document damaged by hand is read as far as it can be: what it can't hold is none.
  const safe: TokensDoc = {
    ...doc,
    overrides: record(doc.overrides) ? doc.overrides : {},
    custom: Array.isArray(doc.custom) ? doc.custom.filter((t) => record(t) && typeof t.id === 'string') : []
  };
  return siteTokens(typeof side.site?.themeId === 'string' ? side.site.themeId : '', safe, scheme);
}

/** Whether a side's visitors can see its dark palette. */
const hasDark = (side: DesignSide) => {
  const mode = side.tokens?.colorSchemeMode;
  return mode === 'system' || mode === 'toggle';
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
  const v = followToken(tokens, t.id);
  if (v === undefined) {
    const to = linkOf(t.value, t.group);
    return { value: { unresolved: to ?? t.id }, family: null };
  }
  if (t.group === 'text' && record(v)) {
    const family = linkOf(v.family) ? followToken(tokens, linkOf(v.family)!) : v.family;
    return { value: { ...v, family }, family: familyName(family) };
  }
  return { value: v, family: t.group === 'font' ? familyName(v) : null };
}

/** A resolved value as short text: CSS as it is, or a text style as `Family weight size/line-height`. */
function valueText(group: TokenDef['group'], v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  if (record(v) && typeof v.unresolved === 'string') return `missing style ${v.unresolved}`;
  if (group === 'text' && record(v)) {
    const family = familyName(v.family) ?? (typeof v.family === 'string' ? v.family : '');
    const parts = [family, v.weight, v.size && v.lineHeight ? `${v.size}/${v.lineHeight}` : v.size]
      .map((p) => (typeof p === 'string' || typeof p === 'number' ? String(p).trim() : ''))
      .filter(Boolean);
    if (typeof v.tracking === 'string' && v.tracking.trim() && v.tracking.trim() !== '0em') parts.push(v.tracking.trim());
    if (typeof v.transform === 'string' && !['none', 'inherit'].includes(v.transform)) parts.push(v.transform);
    return parts.join(' ');
  }
  return JSON.stringify(v as TokenValue) ?? '';
}

/** The tokens whose resolved values differ, in one palette. */
function tokenChanges(before: DesignSide, after: DesignSide, scheme: 'light' | 'dark'): TokenChange[] {
  const a = tokensOf(before, scheme);
  const b = tokensOf(after, scheme);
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

/** A side's theme as ID and version, as its lock pins it. */
function themeText(side: DesignSide): string {
  const id = typeof side.site?.themeId === 'string' ? side.site.themeId : '';
  const lock = side.themeLock?.theme;
  const same = lock && lock.id === id;
  const version = same && typeof lock.version === 'string' ? lock.version : '';
  // A different copy under the same version is another theme: its digest tells them apart.
  const digest = same && typeof lock.digest === 'string' && lock.digest ? `(${lock.digest.slice(0, 12)})` : '';
  return [id, version, digest].filter(Boolean).join(' ');
}

/** A value of a component's property in short: words clipped, a list by its length, an object by what it says. */
export function propText(v: unknown): string {
  const clip = (s: string) => {
    const flat = s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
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

/** A node's name as the layers panel shows it: its own, else its component's, else its kind. */
function nodeLabel(node: GraphNode, defs: DesignSide['components']): string {
  if (typeof node.name === 'string' && node.name.trim()) return node.name.trim();
  if (node.kind === 'instance') {
    const def = Object.hasOwn(defs, node.definitionId) ? defs[node.definitionId] : undefined;
    return def?.name || node.definitionId;
  }
  return node.kind === 'element' ? 'Section' : node.kind[0].toUpperCase() + node.kind.slice(1);
}

/** Every node ID under (and including) `rootId`, slots and all, each once. */
function subtree(page: PageDoc, rootId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
    if (!node) return;
    out.push(id);
    for (const list of childLists(node)) for (const c of list.ids) if (typeof c === 'string') walk(c);
  };
  walk(rootId);
  return out;
}

/** What differs between two placements of components with the same ID; null when nothing that is theirs does. */
function instanceChange(a: InstanceNode, b: InstanceNode, label: string): ComponentChange | null {
  const pa = record(a.props) ? a.props : {};
  const pb = record(b.props) ? b.props : {};
  const props: PropChange[] = [];
  for (const name of [...new Set([...Object.keys(pb), ...Object.keys(pa)])]) {
    const has = (p: Record<string, unknown>) => Object.hasOwn(p, name) && p[name] !== undefined;
    if (has(pa) && has(pb) && sameValue(pa[name], pb[name])) continue;
    if (!has(pa) && !has(pb)) continue;
    const change: PropChange = { name };
    if (has(pa)) change.before = propText(pa[name]);
    if (has(pb)) change.after = propText(pb[name]);
    props.push(change);
  }
  const variants = !sameValue(a.variants ?? {}, b.variants ?? {});
  const styles =
    !sameValue(a.overrides ?? {}, b.overrides ?? {}) ||
    !sameValue(a.itemOverrides ?? {}, b.itemOverrides ?? {}) ||
    !sameValue(a.styles ?? {}, b.styles ?? {});
  const replaced = a.definitionId !== b.definitionId;
  if (!props.length && !variants && !styles && !replaced) return null;
  const out: ComponentChange = { id: b.id, label, definitionId: b.definitionId, change: 'modified' };
  if (props.length) {
    out.props = props.slice(0, PROP_PREVIEWS);
    if (props.length > PROP_PREVIEWS) out.moreProps = props.length - PROP_PREVIEWS;
  }
  if (variants) out.variants = true;
  if (styles) out.styles = true;
  if (replaced) out.replaced = { from: a.definitionId };
  return out;
}

/** A node with what its place in the tree says (its children, its slots' contents) left out: what it is itself. */
function ownPart(node: GraphNode): unknown {
  const { children: _c, slots: _s, ...rest } = node as GraphNode & { children?: unknown; slots?: unknown };
  return rest;
}

/** What changed inside a section both sides have: the components placed in it, and how many other nodes changed. */
function sectionInside(
  a: PageDoc,
  b: PageDoc,
  rootId: string,
  before: DesignSide,
  after: DesignSide
): { components: ComponentChange[]; edits: number; moved: boolean } {
  const ia = subtree(a, rootId);
  const ib = subtree(b, rootId);
  const inA = new Set(ia);
  const inB = new Set(ib);
  const components: ComponentChange[] = [];
  let edits = 0;
  // A node whose children were reordered or regrouped changed too, though each child is the same.
  let structural = false;
  for (const id of ib) {
    const nb = b.nodes[id];
    const na = inA.has(id) ? a.nodes[id] : undefined;
    if (!na) {
      if (nb.kind === 'instance')
        components.push({ id, label: nodeLabel(nb, after.components), definitionId: nb.definitionId, change: 'added' });
      else edits++;
      continue;
    }
    if (na === nb) continue;
    if (!sameValue(childLists(na), childLists(nb))) structural = true;
    if (na.kind === 'instance' && nb.kind === 'instance') {
      const c = instanceChange(na, nb, nodeLabel(nb, after.components));
      if (c) components.push(c);
    } else if (na.kind !== nb.kind) {
      if (na.kind === 'instance')
        components.push({ id, label: nodeLabel(na, before.components), definitionId: na.definitionId, change: 'removed' });
      if (nb.kind === 'instance')
        components.push({ id, label: nodeLabel(nb, after.components), definitionId: nb.definitionId, change: 'added' });
      else edits++;
    } else if (!sameValue(ownPart(na), ownPart(nb))) edits++;
  }
  for (const id of ia) {
    if (inB.has(id)) continue;
    const na = a.nodes[id];
    if (na.kind === 'instance')
      components.push({ id, label: nodeLabel(na, before.components), definitionId: na.definitionId, change: 'removed' });
    else edits++;
  }
  return { components, edits, moved: structural };
}

/**
 * The positions in `order` that keep their relative order with the most of the rest (a longest increasing run of
 * `order`'s values): the sections that stayed, so one section moved shows as one move, not as all the rest moving.
 */
function steady(order: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(order.length).fill(-1);
  const at: number[] = [];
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
    at[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/** A page's sections: its top-level node IDs that name nodes, each once. */
function sectionsOf(page: PageDoc): string[] {
  const ids = Array.isArray(page.rootIds) ? page.rootIds : [];
  return [...new Set(ids.filter((id) => typeof id === 'string' && record(page.nodes) && Object.hasOwn(page.nodes, id)))];
}

/** What changed among the sections of a page both sides have. */
function sectionChanges(a: PageDoc, b: PageDoc, before: DesignSide, after: DesignSide): SectionChange[] {
  const sa = sectionsOf(a);
  const sb = sectionsOf(b);
  const inA = new Set(sa);
  const inB = new Set(sb);
  const kept = sb.filter((id) => inA.has(id));
  const indexA = new Map(sa.map((id, i) => [id, i]));
  const stayed = steady(kept.map((id) => indexA.get(id)!));
  const movedIds = new Set(kept.filter((_, i) => !stayed.has(i)));
  const out: SectionChange[] = [];
  sb.forEach((id, index) => {
    const node = b.nodes[id];
    const label = nodeLabel(node, after.components);
    if (!inA.has(id)) {
      const components: ComponentChange[] = subtree(b, id)
        .map((n) => b.nodes[n])
        .filter((n): n is InstanceNode => n.kind === 'instance')
        .map((n) => ({ id: n.id, label: nodeLabel(n, after.components), definitionId: n.definitionId, change: 'added' }));
      out.push({ id, label, change: 'added', index, components, edits: 0 });
      return;
    }
    const inside = sectionInside(a, b, id, before, after);
    const moved = movedIds.has(id);
    if (!moved && !inside.components.length && !inside.edits && !inside.moved) return;
    out.push({
      id,
      label,
      change: moved ? 'moved' : 'modified',
      index,
      components: inside.components,
      edits: inside.edits + (inside.moved && !inside.edits && !inside.components.length ? 1 : 0)
    });
  });
  sa.forEach((id, index) => {
    if (inB.has(id)) return;
    const node = a.nodes[id];
    const components: ComponentChange[] = subtree(a, id)
      .map((n) => a.nodes[n])
      .filter((n): n is InstanceNode => n.kind === 'instance')
      .map((n) => ({ id: n.id, label: nodeLabel(n, before.components), definitionId: n.definitionId, change: 'removed' }));
    out.push({ id, label: nodeLabel(node, before.components), change: 'removed', index, components, edits: 0 });
  });
  return out;
}

/** A page document as far as a diff reads it: one damaged by hand is a page with no sections. */
function usablePage(p: PageDoc): PageDoc {
  return record(p.nodes) && Array.isArray(p.rootIds) ? p : { ...p, nodes: {}, rootIds: [] };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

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
    const empty = { ...b, nodes: {}, rootIds: [] } as PageDoc;
    if (!Object.hasOwn(before.pages, id)) {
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

/** The structural design diff of `before` (a branch's base, say) and `after` (its head). */
export function diffDesign(before: DesignSide, after: DesignSide): DesignDiff {
  const tokens = Object.fromEntries(DESIGN_DOMAINS.map((d) => [d, [] as TokenChange[]])) as Record<DesignDomain, TokenChange[]>;
  // Tokens are worked out only when what they come from differs: the same documents resolve alike.
  const sameTokens = before.tokens === after.tokens && str(before.site?.themeId) === str(after.site?.themeId);
  if (!sameTokens) {
    for (const t of tokenChanges(before, after, 'light')) tokens[tokenDomain(t.group)].push(t);
    if (hasDark(before) || hasDark(after)) for (const t of tokenChanges(before, after, 'dark')) tokens.color.push(t);
  }
  const diff: DesignDiff = {
    tokens,
    pages: pageChanges(before, after),
    definitions: definitionChanges(before, after),
    counts: { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 }
  };
  const themeA = themeText(before);
  const themeB = themeText(after);
  if (themeA !== themeB) diff.theme = { before: themeA, after: themeB };
  diff.counts = countsOf(diff);
  return diff;
}

function countsOf(diff: DesignDiff): DesignCounts {
  const sections = diff.pages.flatMap((p) => p.sections);
  return {
    color: diff.tokens.color.length,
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
 * first, up to SWATCH_FONTS.
 */
export function designSwatches(diff: DesignDiff, after: DesignSide): DesignSwatches {
  const colors: DesignSwatch[] = [];
  const seen = new Set<string>();
  const add = (id: string, value: string | null, changed: boolean) => {
    const key = value?.toLowerCase();
    if (!value || !key || seen.has(key) || colors.length >= SWATCH_COLORS) return;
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
  for (const t of typography) {
    const f = t.family?.after;
    if (f && t.family?.before !== f && !fonts.includes(f) && fonts.length < SWATCH_FONTS) fonts.push(f);
  }
  return { colors, fonts, counts: diff.counts };
}

const rank = (id: string) => {
  const i = MAIN_FONTS.indexOf(id);
  return i < 0 ? MAIN_FONTS.length : i;
};
