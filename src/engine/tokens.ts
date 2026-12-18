import { tokenVarIndex } from '@shared/token-refs';
import { variantOptions } from '@shared/variants';
import type { NodeTree, OwnerRef, ProjectState, PropSchema, ResponsiveStyles, TokenDef } from '@shared/types';
import { ELEMENT_DEFAULT_TAGS, isBinding } from '@shared/types';
import { ELEMENT_DEFAULT_LABELS } from '@shared/element-defaults';
import { siteTheme } from '@catalogue/index';
import { effectiveTokens, scrimColorVars } from './effective-tokens';
import { colorAtStrength, linkOf, scrimVars, TEXT_VAR_SUFFIXES, tokenVar } from '@shared/styles';
import { ruleToken } from '@shared/start-styles';
import { allTrees, instancesOf } from './tree';
import { itemStyleRecords } from '@shared/item-styles';
import { darkValue } from '@shared/color-scheme';
import { backgroundPaints, isBackgroundImageValue } from '@shared/background-image';
import { filterColors, isFilterValue } from '@shared/filters';
import { isTransformValue, transformTexts } from '@shared/transforms';
import { isTextShadowValue, textShadowColors } from '@shared/text-shadows';
import { buttonOnlyIds, buttonStyleIds } from '@shared/button-styles';
import type { SiteStylesSection } from '@shared/api';
import { sitePresets } from '@shared/element-presets';

export interface TokenRefSite {
  /** Where the reference is, in words ("Home", "Feature card", "Site styles"). */
  label: string;
  /** A node's style, a token's own value, or a token property's value (which must stay a token: never detached). */
  kind: 'style' | 'token' | 'prop';
  /** Style property ID for style references. */
  property?: string;
  /** Token references: the style whose value holds it. */
  tokenId?: string;
  /** Token references: the palette the value is in. A colour's value in the dark palette is `dark`. */
  scheme?: 'light' | 'dark';
  /** Point the reference somewhere else, or replace it with a literal value. */
  replace: (next: unknown) => void;
  /**
   * A style an element started with (#4172), kept for its reset: moved or replaced with its styles, so a reset never
   * brings back a style the site no longer has, but no use of its own.
   */
  start?: true;
}

const refOf = (v: unknown): string | null =>
  v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { token?: unknown }).token === 'string'
    ? (v as { token: string }).token
    : null;

/**
 * What replaces a style's link, at the strength the link painted: another token at the same strength, or the
 * literal colour mixed to it, so a see-through surface stays see-through when its token is replaced or kept as a value.
 */
function atStrengthOf(link: unknown, next: unknown): unknown {
  const alpha = (link as { alpha?: unknown }).alpha;
  if (typeof alpha !== 'number' || !(alpha < 1)) return next;
  const ref = refOf(next);
  if (ref) return { token: ref, alpha };
  return typeof next === 'string' ? colorAtStrength(next.trim(), alpha) : next;
}

/** Where a style preset's rules are, in words. */
const presetPlace = (name: unknown) => `the style preset "${typeof name === 'string' ? name : ''}"`;

/**
 * Visit every `{ token }` reference held in project-owned data: page and shell node styles, instance overrides
 * (shared and per item), project component trees and variant rules, style presets' rules (linked or not), token
 * overrides and custom token values (including text-style families), and the dark palette's colours. Theme-owned definitions and theme defaults are
 * fixed data, so they are not visited.
 */
export function forEachTokenRef(state: ProjectState, fn: (tokenId: string, site: TokenRefSite) => void) {
  const styles = (rs: ResponsiveStyles | undefined, label: string, start?: true) => {
    for (const scope of Object.values(rs ?? {})) {
      if (!scope) continue;
      for (const [k, v] of Object.entries(scope)) {
        // A text style is also written as its bare ID ("text.h2"), which the generator reads as that style (#5307).
        const ref = refOf(v) ?? ruleToken(k, v);
        if (ref)
          fn(ref, {
            label,
            kind: 'style',
            property: k,
            // Nothing in its place takes the rule away (a starting style whose site style is gone, with no value).
            replace: (next) => (next === undefined ? delete scope[k] : (scope[k] = atStrengthOf(v, next) as never)),
            ...(start ? { start } : {})
          });
      }
    }
  };
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') {
      const def = state.components[t.owner.id];
      if (!def || def.owner !== 'project') continue;
      for (const { option: v } of variantOptions(def)) for (const st of Object.values(v.styles ?? {})) styles(st, t.label);
    }
    for (const n of Object.values(t.tree.nodes)) {
      styles(n.styles, t.label);
      styles(n.startStyles, t.label, true);
      if (n.kind === 'instance') for (const o of [...Object.values(n.overrides ?? {}), ...itemStyleRecords(n)]) styles(o, t.label);
    }
  }
  // Each style preset's rules (#5388), which every element linked to it shows.
  for (const p of Object.values(sitePresets(state.tokens)))
    if (p?.styles && typeof p.styles === 'object') styles({ base: p.styles }, `Style preset "${typeof p.name === 'string' ? p.name : ''}"`);
  const groups = new Map(declaredTokens(state).map((t) => [t.id, t.group]));
  const tokenValue = (holder: Record<string, unknown>, key: string, id: string) => {
    const v = holder[key];
    // A stray `token` beside a text style's metrics is not a link; the metrics are its value.
    const ref = linkOf(v, groups.get(id));
    if (ref) return fn(ref, { label: 'Site styles', kind: 'token', tokenId: id, scheme: 'light', replace: (next) => (holder[key] = next) });
    if (v && typeof v === 'object' && 'family' in (v as object)) {
      const fam = v as Record<string, unknown>;
      const fref = refOf(fam.family);
      if (fref) fn(fref, { label: 'Site styles', kind: 'token', tokenId: id, scheme: 'light', replace: (next) => (fam.family = next) });
    }
  };
  for (const id of Object.keys(state.tokens.overrides)) tokenValue(state.tokens.overrides as Record<string, unknown>, id, id);
  for (const t of state.tokens.custom) tokenValue(t as unknown as Record<string, unknown>, 'value', t.id);
  // The dark palette's links, kept while it is turned off too, so turning it back on finds them still pointing somewhere.
  const dark = state.tokens.darkOverrides;
  if (dark && typeof dark === 'object')
    for (const id of Object.keys(dark)) {
      const ref = refOf(dark[id]);
      if (ref)
        fn(ref, {
          label: 'Site styles (dark colors)',
          kind: 'token',
          tokenId: id,
          scheme: 'dark',
          replace: (next) => (dark[id] = next as never)
        });
    }
  forEachTokenPropRef(state, (id, site) => fn(id, { label: site.label, kind: 'prop', replace: site.replace }));
  // The site's element defaults (#5386) hold links only: moved with a replacement, never kept as a plain value.
  forEachElementDefaultRef(state, (id, site) => fn(id, { label: site.label, kind: 'prop', replace: site.replace }));
}

/** Where one of the site's element defaults links to a style: the element, as Site styles names it, and the field. */
interface ElementDefaultRefSite {
  tag: (typeof ELEMENT_DEFAULT_TAGS)[number];
  label: string;
  field: 'textStyle' | 'color';
  /** Point it at another style; anything but a link takes the field back to the theme's own. */
  replace: (next: unknown) => void;
}

/** The elements whose site default links style `tokenId` (#5386), by name, each once. */
export function elementDefaultUses(state: ProjectState, tokenId: string): string[] {
  const out: string[] = [];
  forEachElementDefaultRef(state, (id, site) => {
    if (id === tokenId && !out.includes(ELEMENT_DEFAULT_LABELS[site.tag])) out.push(ELEMENT_DEFAULT_LABELS[site.tag]);
  });
  return out;
}

/** Visit every style the site's element defaults link to (#5386), once per element and field. */
export function forEachElementDefaultRef(state: ProjectState, fn: (tokenId: string, site: ElementDefaultRefSite) => void) {
  const map = state.tokens.elementDefaults as unknown;
  if (!isRecord(map)) return;
  for (const tag of ELEMENT_DEFAULT_TAGS) {
    const row = map[tag];
    if (!isRecord(row)) continue;
    for (const field of ['textStyle', 'color'] as const) {
      const ref = refOf(row[field]);
      if (!ref) continue;
      fn(ref, {
        tag,
        field,
        label: `Site styles (${ELEMENT_DEFAULT_LABELS[tag]})`,
        replace: (next) => {
          const to = refOf(next);
          if (to) row[field] = { token: to };
          else delete row[field];
        }
      });
    }
  }
}

/** Where a token property's value is stored, and the group of tokens it takes. */
export interface TokenPropSite {
  owner: OwnerRef;
  label: string;
  /** The placement holding it; none for a definition's default. */
  nodeId?: string;
  tokenGroup: string;
  replace: (next: unknown) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Visit every token a token property holds, once per place it is stored: placements' values (a list item's or an
 * object's token field included) and the defaults of the project's own definitions. Theme-owned defaults are fixed
 * data. A value bound to an enclosing component's property holds no token of its own.
 */
export function forEachTokenPropRef(
  state: ProjectState,
  fn: (tokenId: string, site: TokenPropSite) => void,
  opts: { themeDesigns?: boolean; trees?: Array<{ owner: OwnerRef; tree: NodeTree; label: string }>; defaults?: boolean } = {}
) {
  const visit = (schema: PropSchema, holder: Record<string, unknown>, key: string, owner: OwnerRef, label: string, nodeId?: string) => {
    const v = holder[key];
    if (v === undefined || isBinding(v)) return;
    if (schema.type === 'token') {
      const ref = refOf(v);
      if (ref) fn(ref, { owner, label, nodeId, tokenGroup: schema.tokenGroup, replace: (next) => (holder[key] = next) });
      return;
    }
    if (schema.type !== 'object' && schema.type !== 'list') return;
    const tokenFields = Object.entries(schema.fields).filter(([, f]) => f.type === 'token');
    if (!tokenFields.length) return;
    const records = schema.type === 'object' ? (isRecord(v) ? [v] : []) : Array.isArray(v) ? v.filter(isRecord) : [];
    for (const r of records) for (const [k, f] of tokenFields) if (Object.hasOwn(r, k)) visit(f, r, k, owner, label, nodeId);
  };
  for (const t of opts.trees ?? allTrees(state)) {
    // A theme-owned design is fixed theme data, locked to its pack: it is neither counted nor rewritten. Validation
    // still reads it (`themeDesigns`), as a design kept from an earlier theme can choose a token the new one lacks.
    if (!opts.themeDesigns && t.owner.kind === 'component' && state.components[t.owner.id]?.owner !== 'project') continue;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind !== 'instance' || !Object.hasOwn(state.components, n.definitionId)) continue;
      for (const [k, schema] of Object.entries(state.components[n.definitionId].properties ?? {}))
        if (Object.hasOwn(n.props, k)) visit(schema, n.props, k, t.owner, t.label, n.id);
    }
  }
  if (opts.defaults === false) return;
  for (const def of Object.values(state.components)) {
    if (def.owner !== 'project') continue;
    const owner: OwnerRef = { kind: 'component', id: def.id };
    for (const schema of Object.values(def.properties ?? {})) {
      visit(schema, schema as unknown as Record<string, unknown>, 'default', owner, def.name);
      // A list's or object's token field has a default of its own, which new items start with.
      if (schema.type === 'list' || schema.type === 'object')
        for (const f of Object.values(schema.fields))
          if (f.type === 'token') visit(f, f as unknown as Record<string, unknown>, 'default', owner, def.name);
    }
  }
}

/** How many times token properties hold each token: uses that can only move to another token, never to a value. */
export function tokenPropUsageCounts(state: ProjectState): Record<string, number> {
  const out: Record<string, number> = {};
  forEachTokenPropRef(state, (id) => (out[id] = (out[id] ?? 0) + 1));
  return out;
}

/** How many times project data refers to each token. */
export function tokenUsageCounts(state: ProjectState): Record<string, number> {
  const out: Record<string, number> = {};
  forEachTokenRef(state, (id, site) => {
    if (!site.start) out[id] = (out[id] ?? 0) + 1;
  });
  return out;
}

/** A piece of CSS text in the project that reads a variable, and where it is; `tokenId` when it is a style's own value. */
export interface CssVarText {
  place: string;
  text: string;
  tokenId?: string;
}

/**
 * Every piece of CSS text that reads a variable: code component sources, literal style values (variants' included, and
 * background images' scrims),
 * styles' own values, the dark palette's, and the site's custom CSS. Collected once, so each style is then looked for
 * in a few strings rather than across the whole project.
 */
export function cssVarTexts(state: ProjectState): CssVarText[] {
  const out: CssVarText[] = [];
  const add = (place: string, text: unknown, tokenId?: string) => {
    if (typeof text !== 'string' || !/var\(/i.test(text)) return;
    out.push({ place, text, ...(tokenId ? { tokenId } : {}) });
  };
  for (const d of Object.values(state.components))
    if (d.owner === 'project' && d.kind === 'code') add(`the source of "${d.name}"`, d.source);
  const styles = (rs: unknown, place: string) => {
    // A background layer's colour or gradient, a drop shadow's colour and a transform's axes are CSS text too, inside their values.
    for (const sc of Object.values((rs ?? {}) as Record<string, Record<string, unknown>>))
      for (const x of Object.values(sc ?? {})) {
        if (isFilterValue(x)) for (const color of filterColors(x)) add(place, color);
        else if (isTextShadowValue(x)) for (const color of textShadowColors(x)) add(place, color);
        else if (isTransformValue(x)) for (const text of transformTexts(x)) add(place, text);
        else if (isBackgroundImageValue(x)) for (const paint of backgroundPaints(x)) add(place, paint);
        else add(place, x);
      }
  };
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') {
      const def = state.components[t.owner.id];
      if (def?.owner !== 'project') continue;
      for (const { option: v } of variantOptions(def)) for (const st of Object.values(v.styles ?? {})) styles(st, t.label);
    }
    for (const n of Object.values(t.tree.nodes)) {
      styles(n.styles, t.label);
      if (n.kind === 'instance') for (const o of Object.values(n.overrides ?? {})) styles(o, t.label);
      for (const o of itemStyleRecords(n)) styles(o, t.label);
    }
  }
  for (const p of Object.values(sitePresets(state.tokens)))
    if (p?.styles && typeof p.styles === 'object') styles({ base: p.styles }, presetPlace(p.name));
  const labels = new Map(declaredTokens(state).map((t) => [t.id, t.label]));
  for (const [id, v] of [...Object.entries(state.tokens.overrides), ...state.tokens.custom.map((c) => [c.id, c.value] as const)])
    // A text style's metrics are its own values, each of which can read another style's variable.
    add(
      `the site style "${labels.get(id) ?? id}"`,
      v && typeof v === 'object'
        ? Object.values(v)
            .filter((x) => typeof x === 'string')
            .join('\n')
        : v,
      id
    );
  // The dark palette's colours too, kept while it is turned off, so turning it back on finds nothing missing.
  for (const [id, v] of Object.entries(state.tokens.darkOverrides ?? {})) add(`the dark palette's "${labels.get(id) ?? id}"`, v, id);
  add("the site's custom CSS", state.site.globalCss);
  // A <style> of the author's own in every page's <head> reads the published site's variables too (#5307).
  // Read whole: a `<!--` inside <style> is no comment to the browser, so a variable seen anywhere in it counts.
  add("the site's head code", state.site.headCode);
  return out;
}

// One CSS comment, as a pattern with one way to match it: its opener, then anything up to the first closer. Bounded,
// so each `var(` the search starts from costs the same however long the text runs: a comment of a few words, as one
// beside a variable's name is, and never thousands of characters.
export const CSS_COMMENT = String.raw`\/\*[^*]{0,400}\*{1,40}(?:[^/*][^*]{0,400}\*{1,40}){0,8}\/`;

/** Places CSS text names a token's variable. Pass `texts` from `cssVarTexts` when looking for several styles at once. */
export function literalTokenUses(state: ProjectState, tokenId: string, texts: readonly CssVarText[] = cssVarTexts(state)): string[] {
  // CSS reads the function's name in any case (VAR() too); the variable's own name is case-sensitive.
  // A text style is also read one metric at a time (`--so-text-h1-size`, #4530).
  const metrics = tokenId.startsWith('text.') ? `(?:-(?:${TEXT_VAR_SUFFIXES.join('|')}))?` : '';
  // A CSS comment may sit on either side of the name, as whitespace may (`var(/* accent */ --so-…)`). Read from the text
  // as written (a `/*` in a string opens no comment), with a comment pattern that matches one way only, so a run of
  // them is read in linear time.
  // Whitespace, then comments each followed by whitespace: one way to read any gap, so nothing is tried twice.
  const gap = `\\s*(?:${CSS_COMMENT}\\s*){0,8}`;
  const re = new RegExp(`[vV][aA][rR]\\(${gap}${tokenVar(tokenId).replace(/[-]/g, '\\-')}${metrics}${gap}[,)]`);
  const out = new Set<string>();
  for (const x of texts) if (x.tokenId !== tokenId && re.test(x.text)) out.add(x.place);
  return [...out];
}

/** Where the project links to one site style, by stable ids, as Site styles names it. */
export interface TokenUsePlaces {
  /** Pages, by page id. */
  pages: Map<string, string>;
  /** The header, the footer, and collections' entry and archive layouts, by owner. */
  shared: Map<string, string>;
  /** Components, by definition id. */
  components: Map<string, string>;
  /** Styles whose own value follows it, by token id: overrides and the project's styles, including one the theme no longer declares. */
  styles: Map<string, string>;
  /** Colours whose dark-palette value follows it, by token id (kept while the dark palette is off too). */
  dark: Map<string, string>;
  /** Style presets whose rules use it, by preset id (#5388). */
  presets: Map<string, string>;
  /** The site's element defaults that link to it (#5386), by element, as Site styles names each. */
  elements: Map<string, string>;
}

/**
 * Where the project links to each site style: the same links `tokenUsageCounts` counts, grouped by where they are, so
 * every counted use can be named. The project's own components count whether or not they are placed (their
 * definitions are project data); a theme's component counts where it is placed, for the styles its design sets.
 * Links between styles are the ones saved in the project: a theme's own defaults are not.
 */
export function tokenUsePlaces(state: ProjectState): Map<string, TokenUsePlaces> {
  const uses = new Map<string, TokenUsePlaces>();
  const at = (id: string) =>
    uses.get(id) ??
    uses
      .set(id, {
        pages: new Map(),
        shared: new Map(),
        components: new Map(),
        styles: new Map(),
        dark: new Map(),
        presets: new Map(),
        elements: new Map()
      })
      .get(id)!;
  const markFor = (owner: OwnerRef, label: string) => (id: string) => {
    if (owner.kind === 'page') at(id).pages.set(owner.id, label);
    else if (owner.kind === 'component') at(id).components.set(owner.id, label);
    else at(id).shared.set(`${owner.kind}:${owner.id}`, label);
  };
  const scan = (styles: unknown, mark: (id: string) => void) => {
    for (const scope of Object.values((styles ?? {}) as Record<string, Record<string, unknown>>))
      for (const [k, v] of Object.entries(scope ?? {})) {
        // A text style written as its bare ID is a link too, as tokenUsageCounts counts it.
        const ref = refOf(v) ?? ruleToken(k, v);
        if (ref) mark(ref);
      }
  };
  for (const t of allTrees(state)) {
    const mark = markFor(t.owner, t.label);
    if (t.owner.kind === 'component') {
      const def = state.components[t.owner.id];
      if (!def || (def.owner !== 'project' && !instancesOf(state, def.id).length)) continue;
      for (const { option: v } of variantOptions(def)) for (const st of Object.values(v.styles ?? {})) scan(st, mark);
    }
    for (const n of Object.values(t.tree.nodes)) {
      scan(n.styles, mark);
      if (n.kind === 'instance') for (const o of [...Object.values(n.overrides ?? {}), ...itemStyleRecords(n)]) scan(o, mark);
    }
  }
  for (const [presetId, p] of Object.entries(sitePresets(state.tokens)))
    if (p?.styles && typeof p.styles === 'object') scan({ base: p.styles }, (id) => at(id).presets.set(presetId, p.name));
  // A placement's token property (an accent colour, a spacing step) uses the style it chooses, as does a default.
  forEachTokenPropRef(state, (id, site) => markFor(site.owner, site.label)(id));
  // Styles that follow it, as `forEachTokenRef` finds them, so every one it counts is named.
  const labels = new Map(declaredTokens(state).map((t) => [t.id, t.label]));
  forEachTokenRef(state, (id, site) => {
    if (site.kind !== 'token' || !site.tokenId) return;
    (site.scheme === 'dark' ? at(id).dark : at(id).styles).set(site.tokenId, labels.get(site.tokenId) ?? site.tokenId);
  });
  forEachElementDefaultRef(state, (id, site) => at(id).elements.set(site.tag, ELEMENT_DEFAULT_LABELS[site.tag]));
  return uses;
}

/** The first variable a background image's scrim names that none of the site's colours writes, if there is one. */
export function missingScrimColor(state: ProjectState, scrim: string): string | undefined {
  const names = scrimVars(scrim);
  if (!names.length) return undefined;
  const colors = scrimColorVars(state);
  return names.find((n) => !colors.has(n));
}

/** Theme tokens plus the project's custom tokens, without overrides applied. */
export function declaredTokens(state: ProjectState): TokenDef[] {
  return [...siteTheme(state).tokens, ...state.tokens.custom];
}

/**
 * The section of Site styles a style is edited in, as its own panel finds it (SiteStyles' jumpToToken): the theme's
 * button styles in Buttons, colours in Colors, fonts in Basics, text styles in Text styles, the rest in Layout. Null
 * when the site has no such style.
 */
export function styleSection(state: ProjectState, tokenId: string): SiteStylesSection | null {
  const theme = siteTheme(state).tokens;
  const t = declaredTokens(state).find((d) => d.id === tokenId);
  if (!t) return null;
  const buttons = buttonStyleIds(theme);
  if (buttonOnlyIds(buttons).includes(t.id)) return 'tok-buttons';
  if (t.group === 'color') return 'tok-color';
  if (t.group === 'font') return 'tok-basics';
  if (t.group === 'text') return 'tok-text';
  return 'tok-layout';
}

/**
 * The first token that refers back to itself through the styles it links to, or null. The dark palette is checked
 * as well (whether or not it is turned on): there a colour's own dark value replaces its light one, so links that are
 * harmless in each map apart can loop once laid over each other.
 */
export function findTokenCycle(state: ProjectState): string | null {
  return findTokenCycleIn(state, 'light') ?? findTokenCycleIn(state, 'dark');
}

/** The first token that refers back to itself in one palette. */
export function findTokenCycleIn(state: ProjectState, scheme: 'light' | 'dark'): string | null {
  return tokenLoopIn(state, scheme)?.from ?? null;
}

/** The first loop of links in one palette: the token it was found from, and the tokens on the loop itself. */
export function tokenLoopIn(state: ProjectState, scheme: 'light' | 'dark'): { from: string; loop: string[] } | null {
  const declared = declaredTokens(state);
  const byId = new Map(declared.map((t) => [t.id, t]));
  const dark = scheme === 'dark' ? state.tokens.darkOverrides : undefined;
  if (scheme === 'dark' && (!dark || typeof dark !== 'object')) return null;
  const light = (id: string) => (Object.hasOwn(state.tokens.overrides, id) ? state.tokens.overrides[id] : byId.get(id)?.value);
  const value = (id: string) => {
    const own = dark && byId.get(id)?.group === 'color' && Object.hasOwn(dark, id) ? darkValue(dark[id]) : null;
    return own ?? light(id);
  };
  // Literal CSS can follow other styles too. CSS variables in fallbacks participate
  // in the browser's cycle check even when the primary value is available.
  const index = tokenVarIndex(declared);
  const dependencies = (id: string) => {
    const v = value(id);
    const link = linkOf(v, byId.get(id)?.group);
    if (link) return [link];
    if (typeof v !== 'string' || !v.includes('--so-')) return [];
    const edges: string[] = [];
    for (const match of v.matchAll(/\bvar\(\s*(--so-[\w-]+)\s*[,)]/gi)) {
      const target = index.get(match[1]);
      if (target) edges.push(target.id);
    }
    return edges;
  };
  const clear = new Set<string>();
  const path: string[] = [];
  const at = new Map<string, number>();
  function visit(id: string): string[] | null {
    if (clear.has(id)) return null;
    const seen = at.get(id);
    if (seen !== undefined) return path.slice(seen);
    at.set(id, path.length);
    path.push(id);
    for (const next of dependencies(id)) {
      const loop = visit(next);
      if (loop) return loop;
    }
    at.delete(id);
    path.pop();
    clear.add(id);
    return null;
  }
  for (const t of declared) {
    const loop = visit(t.id);
    if (loop) return { from: t.id, loop };
  }
  return null;
}

/** A token's value after following its links, in one palette. */
export function resolvedTokenValue(
  state: ProjectState,
  tokenId: string,
  scheme: 'light' | 'dark' = 'light'
): TokenDef['value'] | undefined {
  const tokens = effectiveTokens(state, scheme);
  let v = tokens.find((t) => t.id === tokenId)?.value;
  const seen = new Set([tokenId]);
  while (v && typeof v === 'object' && 'token' in v) {
    const ref = (v as { token: string }).token;
    if (seen.has(ref)) throw new Error('That site style refers to itself in a loop.');
    seen.add(ref);
    v = tokens.find((t) => t.id === ref)?.value;
  }
  if (v === undefined) throw new Error('That site style refers to a style that does not exist.');
  return v;
}

/** Whether a colour looks different in the dark palette and is used directly by a style: one value cannot be kept for both palettes. */
export function darkBlocksKeep(state: ProjectState, t: TokenDef, directlyStyled?: ReadonlySet<string>): boolean {
  if (t.group !== 'color' || !state.tokens.darkOverrides) return false;
  try {
    if (JSON.stringify(resolvedTokenValue(state, t.id, 'dark')) === JSON.stringify(resolvedTokenValue(state, t.id))) return false;
  } catch {
    return false;
  }
  // The styles stored values set directly, when worked out already for several styles at once.
  if (directlyStyled) return directlyStyled.has(t.id);
  let direct = false;
  forEachTokenRef(state, (id, site) => {
    if (id === t.id && site.kind === 'style' && !site.start) direct = true;
  });
  return direct;
}
