import { importedFiles } from '@engine/component-package';
import { effectiveTokens } from '@engine/effective-tokens';
import { hasStorefront, storefrontTemplate, TEMPLATE_KINDS, withStorefrontTemplates } from '@engine/storefront-templates';
import { CSS_COMMENT } from '@engine/tokens';
import { allTrees } from '@engine/tree';
import { siteTheme } from '@catalogue/index';
import { RUNTIME_DIR } from '@generator/primitives';
import { entryNounLower } from '@shared/collections';
import { defFile } from '@shared/component-paths';
import { ruleToken } from '@shared/start-styles';
import { linkOf, TEXT_VAR_SUFFIXES, tokenVar } from '@shared/styles';
import type { ComponentDefinition, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import { variantOptions } from '@shared/variants';
import { layoutShows, listed, shellReach } from '../../component-reach';

/** A section that can read a text style, and where it shows: "Centered hero", "on Home and About, and on every service". */
export interface TextStyleSection {
  name: string;
  where: string;
}

/** Which of the site's sections can read a text style, as Site styles says it (#6934). */
export interface TextStyleReach {
  /** The sections named, in site order. */
  sections: TextStyleSection[];
  /** The rest, counted, with everywhere they show. */
  more?: { count: number; where: string };
  /** The theme's base stylesheet sets it on plain elements, which any page can have. */
  base: boolean;
}

/** The most sections named: past it, the first few are and the rest are counted. */
const MAX_SECTIONS = 6;

const LINK_CLASSES = ['so-btn', 'so-link', 'so-plain-link'];

/**
 * What SiteOrigin Studio's own helpers add to a component that renders them: the classes a theme's base stylesheet gives a
 * text style to (`.so-rich h4`), and the text styles they read themselves. Held to the helpers' code by tests.
 */
export const HELPER_READS: Readonly<Record<string, { classes?: string[]; styles?: string[] }>> = {
  'ButtonAction.svelte': { classes: LINK_CLASSES },
  'Carousel.svelte': { classes: ['so-carousel__status'] },
  'Link.svelte': { classes: LINK_CLASSES },
  'RichText.svelte': { classes: [...LINK_CLASSES, 'so-rich'] },
  'ShopCard.svelte': { classes: ['so-btn'], styles: ['text.card-title', 'text.h2'] },
  'ShopFilters.svelte': { classes: ['so-btn'] },
  'ShopNote.svelte': { classes: ['so-btn'] },
  'ShopPurchase.svelte': { classes: ['so-btn'] },
  'Table.svelte': { classes: LINK_CLASSES }
};

const VAR_READ = new RegExp(`var\\(\\s*(?:${CSS_COMMENT}\\s*){0,8}(--so-text-[\\w-]+)`, 'gi');

/** A selector's alternatives, split at the commas outside its parentheses. */
function alternatives(selector: string): string[] {
  const out = [''];
  let depth = 0;
  for (const c of selector) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && !depth) out.push('');
    else out[out.length - 1] += c;
  }
  return out;
}

/** Where a tree shows: every page, pages by title, collections' archives, and every page a layout makes. */
interface Shown {
  everyPage?: boolean;
  named: string[];
  every: string[];
}

/** Where a tree's sections show, or null for one that shows nowhere yet (a layout of a collection with no pages). */
function shownAt(state: ProjectState, owner: OwnerRef): Shown | null {
  const layout = (kind: string, id: string): Shown => {
    const c = Object.hasOwn(state.collections ?? {}, id) ? state.collections[id] : undefined;
    return kind === 'template'
      ? { named: [], every: [`every ${entryNounLower(c)}`] }
      : { named: [`the ${c?.settings?.name || id} archive`], every: [] };
  };
  if (owner.kind === 'page') return { named: [state.pages[owner.id]?.title || 'a page'], every: [] };
  if (owner.kind === 'shell') {
    const r = shellReach(state, owner.id);
    if (r.everyPage) return { everyPage: true, named: [], every: [] };
    const layouts = [...r.layouts.keys()].map((key) => layout(key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)));
    const named = [...r.pages.map((id) => state.pages[id]?.title || 'a page'), ...layouts.flatMap((l) => l.named)];
    const every = layouts.flatMap((l) => l.every);
    return named.length || every.length ? { named, every } : null;
  }
  return layoutShows(state, owner) ? layout(owner.kind, owner.id) : null;
}

/** "on Home and About, and on every service": each place once, the first few named. */
function whereText(places: Iterable<Shown>): string {
  const all = [...places];
  if (all.some((p) => p.everyPage)) return 'on every page';
  const named = new Set(all.flatMap((p) => p.named));
  const every = new Set(all.flatMap((p) => p.every));
  return [named, every]
    .filter((names) => names.size)
    .map((names) => `on ${listed([...names])}`)
    .join(', and ');
}

/**
 * Which sections can read each text style and where they show, worked out from the project and its theme (#6934). A
 * section is a component placed on a page, in the header or footer, or in a collection's layout; it can read a style its
 * own design, a component inside it or this placement's changes name, whichever option it shows. A style another one
 * takes a metric from is read wherever that one is. Each design is read once and each tree walked once, with a step
 * after each, so a large site's answer is worked out in parts.
 */
export function* textStyleReachSteps(project: ProjectState): Generator<void, Record<string, TextStyleReach>, void> {
  const state = withStorefrontTemplates(project);
  const texts = effectiveTokens(state).filter((t) => t.group === 'text');
  const ids = new Set(texts.map((t) => t.id));
  const byVar = new Map(texts.flatMap((t) => TEXT_VAR_SUFFIXES.map((k) => [`${tokenVar(t.id)}-${k}`, t.id] as const)));

  /** Adds the text styles CSS text reads. */
  const readText = (css: string, into: Set<string>) => {
    for (const m of css.matchAll(VAR_READ)) {
      const id = byVar.get(m[1]);
      if (id) into.add(id);
    }
  };
  /** Adds the text styles a value names at any depth: a link, a bare text style, or CSS text that reads one. */
  const readValue = (v: unknown, into: Set<string>, prop = '') => {
    const ref = ruleToken(prop, v);
    if (ref) {
      if (ids.has(ref)) into.add(ref);
    } else if (typeof v === 'string') readText(v, into);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) readValue(x, into, k);
  };

  /** The text styles each one takes a metric from, or follows whole. */
  const follows = new Map<string, Set<string>>();
  for (const t of texts) {
    const into = new Set<string>();
    const link = linkOf(t.value, 'text');
    if (link && ids.has(link)) into.add(link);
    else if (t.value && typeof t.value === 'object') for (const x of Object.values(t.value)) if (typeof x === 'string') readText(x, into);
    follows.set(t.id, into);
  }
  const withFollowed = (read: Set<string>) => {
    // A Set's walk takes in what is added to it on the way.
    for (const id of read) for (const to of follows.get(id) ?? []) read.add(to);
    return read;
  };

  // What the theme's base stylesheet gives a text style to: classes a component's markup can carry, or any element.
  const byClass: Array<{ classes: string[]; styles: Set<string> }> = [];
  const base = new Set<string>();
  for (const [, selector, body] of (siteTheme(state).baseCss ?? '').replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const styles = new Set<string>();
    // A variable set from a text style's (a script's larger Eyebrow) changes that style rather than using it.
    for (const rule of body.split(';')) if (!rule.trim().startsWith('--')) readText(rule, styles);
    if (!styles.size) continue;
    withFollowed(styles);
    for (const one of alternatives(selector.replace(/:not\([^()]*\)/g, ''))) {
      const classes = [...one.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);
      if (classes.length) byClass.push({ classes, styles });
      else for (const id of styles) base.add(id);
    }
  }
  const classNames = new Set(byClass.flatMap((r) => r.classes));
  yield;

  const byFile = new Map(Object.values(state.components).map((d) => [defFile(d), d.id]));
  /** What one design reads itself, the classes its markup can carry, and the designs it renders. */
  interface Reads {
    styles: Set<string>;
    classes: Set<string>;
    inside: Set<string>;
  }
  const helper = (file: string, into: Reads) => {
    const reads = Object.hasOwn(HELPER_READS, file) ? HELPER_READS[file] : undefined;
    for (const c of reads?.classes ?? []) into.classes.add(c);
    for (const id of reads?.styles ?? []) if (ids.has(id)) into.styles.add(id);
  };
  const readNode = (n: GraphNode, into: Reads) => {
    if ('styles' in n) readValue(n.styles, into.styles);
    if (n.kind === 'instance') {
      into.inside.add(n.definitionId);
      readPlacement(n, into.styles);
    } else if (n.kind === 'text' && n.rich) helper('RichText.svelte', into);
    else if (n.kind === 'link') helper('Link.svelte', into);
    else if (n.kind === 'element' && n.carousel) helper('Carousel.svelte', into);
  };
  /** What a placement names of its own: its style changes, for every item or one, and the text styles it chooses. */
  const readPlacement = (n: Extract<GraphNode, { kind: 'instance' }>, into: Set<string>) => {
    readValue(n.overrides, into);
    readValue(n.itemOverrides, into);
    const schemas = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId].properties : undefined;
    for (const [k, schema] of Object.entries(schemas ?? {}))
      if (schema.type === 'token' && schema.tokenGroup === 'text') readValue(n.props?.[k], into);
      else if (schema.type === 'list' || schema.type === 'object') {
        const value = n.props?.[k];
        const fields = Object.entries(schema.fields).filter(([, f]) => f.type === 'token' && f.tokenGroup === 'text');
        if (fields.length)
          for (const item of Array.isArray(value) ? value : [value])
            for (const [f] of fields) readValue((item as Record<string, unknown> | undefined)?.[f], into);
      }
  };
  const readDesign = (def: ComponentDefinition): Reads => {
    const reads: Reads = { styles: new Set(), classes: new Set(), inside: new Set(def.dependencies ?? []) };
    for (const schema of Object.values(def.properties ?? {}))
      for (const s of schema.type === 'list' || schema.type === 'object' ? Object.values(schema.fields) : [schema])
        if (s.type === 'token' && s.tokenGroup === 'text') readValue(s.default, reads.styles);
    for (const n of Object.values(def.tree?.nodes ?? {})) readNode(n, reads);
    for (const { option } of variantOptions(def)) readValue(option.styles, reads.styles);
    if (def.kind === 'code' && def.source) {
      readText(def.source, reads.styles);
      for (const c of classNames) if (new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(def.source)) reads.classes.add(c);
      for (const file of importedFiles(def.source, defFile(def))) {
        const id = byFile.get(file);
        if (id) reads.inside.add(id);
        else if (file.startsWith(`${RUNTIME_DIR}/`)) helper(file.slice(RUNTIME_DIR.length + 1), reads);
      }
    }
    // A design's generated file edited outside the app still takes that design's shared styles.
    if (def.generatedFrom) reads.inside.add(def.generatedFrom);
    return reads;
  };

  const designs = new Map<string, Reads>();
  const sections = new Map<string, Set<string>>();
  /** The text styles a placed design can read, its own and those of every design inside it. */
  function* sectionReads(defId: string): Generator<void, Set<string>, void> {
    const known = sections.get(defId);
    if (known) return known;
    const styles = new Set<string>();
    const classes = new Set<string>();
    const inside = new Set([defId]);
    for (const id of inside) {
      let reads = designs.get(id);
      if (!reads) {
        if (!Object.hasOwn(state.components, id)) continue;
        designs.set(id, (reads = readDesign(state.components[id])));
        yield;
      }
      for (const s of reads.styles) styles.add(s);
      for (const c of reads.classes) classes.add(c);
      for (const d of reads.inside) inside.add(d);
    }
    for (const rule of byClass) if (rule.classes.every((c) => classes.has(c))) for (const s of rule.styles) styles.add(s);
    sections.set(defId, withFollowed(styles));
    return styles;
  }

  /** Where each section that reads a style shows, by style and then by the section's name. */
  const found = new Map<string, Map<string, Set<Shown>>>([...ids].map((id) => [id, new Map()]));
  const add = (read: Iterable<string>, name: string, at: Shown) => {
    for (const id of read) {
      const bySection = found.get(id)!;
      const places = bySection.get(name);
      if (places) places.add(at);
      else bySection.set(name, new Set([at]));
    }
  };
  for (const { owner, tree } of allTrees(state)) {
    if (owner.kind === 'component') continue;
    const at = shownAt(state, owner);
    if (!at) continue;
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance' || !Object.hasOwn(state.components, n.definitionId)) continue;
      const name = state.components[n.definitionId].name;
      add(yield* sectionReads(n.definitionId), name, at);
      const own = new Set<string>();
      readPlacement(n, own);
      if (own.size) add(withFollowed(own), name, at);
    }
    yield;
  }
  // A store's own pages, each made from one design without placing it.
  if (hasStorefront(state.site))
    for (const kind of TEMPLATE_KINDS) {
      const def = storefrontTemplate(state, kind);
      add(yield* sectionReads(def.id), def.name, { named: [], every: [`every ${kind} page`] });
    }

  const out: Record<string, TextStyleReach> = {};
  for (const [id, bySection] of found) {
    const all = [...bySection];
    const shown = all.length > MAX_SECTIONS ? all.slice(0, MAX_SECTIONS - 1) : all;
    const rest = all.slice(shown.length);
    out[id] = {
      sections: shown.map(([name, places]) => ({ name, where: whereText(places) })),
      ...(rest.length ? { more: { count: rest.length, where: whereText(new Set(rest.flatMap(([, places]) => [...places]))) } } : {}),
      base: base.has(id)
    };
    yield;
  }
  return out;
}

/** What an open text style says of its reach: one line, or a line that leads a list. `direct`: an element of a page uses it itself. */
export function textStyleReachText(reach: TextStyleReach | undefined, direct: boolean): { lead: string; list: string[]; base: string } {
  const sections = reach?.sections ?? [];
  const more = reach?.more;
  const list = [...sections.map((s) => `${s.name} ${s.where}`), ...(more ? [`${more.count} more sections ${more.where}`] : [])];
  const base = reach?.base ? `The theme's base styles ${list.length ? 'also ' : ''}use it, on any page.` : '';
  if (list.length === 1) return { lead: `Used by ${list[0]}.`, list: [], base };
  if (list.length) return { lead: `Used by ${sections.length + (more?.count ?? 0)} sections:`, list, base };
  return { lead: base || direct ? '' : 'No section on this site uses this style.', list, base };
}
