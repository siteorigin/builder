import { importSpecifiers } from '@engine/component-package';
import { effectiveTokens } from '@engine/effective-tokens';
import { hasStorefront, storefrontTemplate, TEMPLATE_KINDS, withStorefrontTemplates } from '@engine/storefront-templates';
import { CSS_COMMENT } from '@engine/tokens';
import { allTrees, subtreeIds } from '@engine/tree';
import { siteTheme } from '@catalogue/index';
import { RUNTIME_DIR } from '@generator/primitives';
import { entryNounLower } from '@shared/collections';
import { defFile } from '@shared/component-paths';
import { elementTextStyle, fallbackTextStyle } from '@shared/element-defaults';
import { collectionLanguage, siteLanguage } from '@shared/languages';
import { pagesShowing, type ShellPart } from '@shared/page-shell';
import { shellLanguage, shellLanguages, shellMarkFor } from '@shared/shell-languages';
import { ruleToken } from '@shared/start-styles';
import { linkOf, TEXT_VAR_SUFFIXES, tokenVar } from '@shared/styles';
import type { ComponentDefinition, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import { itemStyleRecords } from '@shared/item-styles';
import { variantOptions } from '@shared/variants';
import { layoutShows, listed } from '../../component-reach';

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

const HELPER_CLASSES: ReadonlySet<string> = new Set(['so-filter__pill', ...Object.values(HELPER_READS).flatMap((r) => r.classes ?? [])]);

const VAR_READ = new RegExp(`var\\(\\s*(?:${CSS_COMMENT}\\s*){0,8}(--so-text-[\\w-]+)`, 'gi');

/** The text split at each `at` outside parentheses. */
function splitOutside(text: string, at: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === at && depth <= 0) (out.push(text.slice(from, i)), (from = i + 1));
  }
  return [...out, text.slice(from)];
}

/** The most ways one selector is read: past it, the rest are left out. */
const MAX_WAYS = 2000;

/**
 * The classes an element's markup must have for a selector to match, for each way it can: `:is(.a, .b) h2` matches with
 * either. What `:not()` holds is no class of it.
 */
export function classesNeeded(selector: string): string[][] {
  return splitOutside(selector, ',').flatMap((one) => {
    let ways: string[][] = [[]];
    let plain = '';
    let at = 0;
    for (const m of one.matchAll(/:([\w-]+)\(/g)) {
      if (m.index < at) continue;
      plain += one.slice(at, m.index) + ' ';
      let depth = 1;
      let end = m.index + m[0].length;
      const from = end;
      while (end < one.length && depth) (one[end] === '(' ? depth++ : one[end] === ')' && depth--, end++);
      at = end;
      if (/^(?:is|where|has|global|host)$/i.test(m[1])) {
        const inner = classesNeeded(one.slice(from, end - 1));
        ways = ways.flatMap((w) => inner.map((i) => [...w, ...i])).slice(0, MAX_WAYS);
      }
    }
    plain += one.slice(at);
    const classes = [...plain.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);
    return ways.map((w) => [...w, ...classes]);
  });
}

/** Each declaration of a stylesheet with the selectors of the rules it is in, outermost first, read in one pass. */
export function* declarations(css: string): Generator<{ selectors: string[]; text: string }> {
  // A comment's opener inside a string opens none.
  const text = css.replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (m[0] === '/' ? ' ' : m));
  const within: string[] = [];
  let from = 0;
  let parens = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      // A string's braces and semicolons are its own.
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '(') parens++;
    else if (c === ')') parens--;
    else if (c === '{' || c === '}' || (c === ';' && parens <= 0)) {
      const part = text.slice(from, i).trim();
      from = i + 1;
      parens = 0;
      if (c === '{') within.push(part);
      else {
        if (part && within.length) yield { selectors: within.filter((s) => !s.startsWith('@')), text: part };
        if (c === '}') within.pop();
      }
    }
  }
}

/** The project file an import in the file `from` names, or null for a package's. */
function importedFile(specifier: string, from: string): string | null {
  const alias = /^[$#]lib\//.test(specifier);
  if (!alias && !/^\.\.?\//.test(specifier)) return null;
  const path = alias ? ['src', 'lib'] : from.split('/').slice(0, -1);
  for (const part of (alias ? specifier.slice(5) : specifier).split('/'))
    if (part === '..') path.pop();
    else if (part !== '.') path.push(part);
  return path.join('/');
}

/** Where a tree shows: every page, pages and archives by their names, and every page a layout makes; each by its identity. */
interface Shown {
  everyPage?: boolean;
  named: Map<string, string>;
  every: Map<string, string>;
}

/** A collection's entry or archive layout, added as a place. */
function addLayout(state: ProjectState, kind: string, id: string, to: Shown) {
  const c = Object.hasOwn(state.collections ?? {}, id) ? state.collections[id] : undefined;
  if (kind === 'template') to.every.set(`template:${id}`, `every ${entryNounLower(c)}`);
  else to.named.set(`archive:${id}`, `the ${c?.settings?.name || id} archive`);
}
const addPage = (state: ProjectState, id: string, to: Shown) => to.named.set(`page:${id}`, state.pages[id]?.title || 'a page');
const addStorefront = (kind: string, to: Shown) => to.every.set(`storefront:${kind}`, `every ${kind} page`);

/** Where a page's or a collection layout's sections show, or null for a layout that shows nowhere yet. */
function shownAt(state: ProjectState, owner: OwnerRef): Shown | null {
  const at: Shown = { named: new Map(), every: new Map() };
  if (owner.kind === 'page') addPage(state, owner.id, at);
  else if (layoutShows(state, owner)) addLayout(state, owner.kind, owner.id, at);
  else return null;
  return at;
}

/**
 * Where the header's or footer's sections show, by node: on every page, or where one hides that part or the section is
 * in another language's version of it, on the pages that show it. Null for a section that shows nowhere.
 */
function shellShown(state: ProjectState, part: ShellPart): (nodeId: string) => Shown | null {
  const tree = state.site.shell[part];
  const marks = shellLanguages(tree);
  const site = siteLanguage(state.site);
  // Each node's language version, from one walk of the part ('' for the unmarked one).
  const markOf = new Map<string, string>();
  if (marks.length)
    for (const root of tree.rootIds) for (const id of subtreeIds(tree, root)) markOf.set(id, shellLanguage(tree.nodes[root]) ?? '');
  const known = new Map<string | undefined, Shown | null>();
  return (nodeId) => {
    const mark = markOf.get(nodeId);
    const before = known.get(mark);
    if (before !== undefined) return before;
    const at: Shown = { named: new Map(), every: new Map() };
    const pages = pagesShowing(state, part, nodeId);
    for (const p of pages) addPage(state, p.id, at);
    let all = pages.length === state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).length;
    const shows = (language: string) => mark === undefined || shellMarkFor(marks, language, site) === mark;
    for (const [id, c] of Object.entries(state.collections ?? {}))
      for (const kind of ['template', 'archive'] as const)
        if (layoutShows(state, { kind, id })) {
          if (shows(collectionLanguage(state, c.settings))) addLayout(state, kind, id, at);
          else all = false;
        }
    if (hasStorefront(state.site)) {
      if (shows(site)) for (const kind of TEMPLATE_KINDS) addStorefront(kind, at);
      else all = false;
    }
    const shown = all ? { ...at, everyPage: true } : at.named.size || at.every.size ? at : null;
    known.set(mark, shown);
    return shown;
  };
}

/** "on Home and About, and on every service": each place once, the first few named. */
function whereText(places: Iterable<Shown>): string {
  const all = [...places];
  if (all.some((p) => p.everyPage)) return 'on every page';
  const named = new Map(all.flatMap((p) => [...p.named]));
  const every = new Map(all.flatMap((p) => [...p.every]));
  return [named, every]
    .filter((names) => names.size)
    .map((names) => `on ${listed([...names.values()])}`)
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
  const byVar = new Map<string, string>(texts.flatMap((t) => TEXT_VAR_SUFFIXES.map((k) => [`${tokenVar(t.id)}-${k}`, t.id] as const)));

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
  const byClass: Array<{ classes: string[]; styles: Set<string>; met?: true }> = [];
  const base = new Set<string>();
  let read = 0;
  for (const { selectors, text } of declarations(siteTheme(state).baseCss ?? '')) {
    if (++read % 200 === 0) yield;
    // A text style's own variable set again (a script's larger Eyebrow) changes that style rather than using it.
    if (text.startsWith('--so-text-')) continue;
    const styles = new Set<string>();
    readText(text, styles);
    if (!styles.size) continue;
    withFollowed(styles);
    let ways: string[][] = [[]];
    for (const selector of selectors) ways = ways.flatMap((w) => classesNeeded(selector).map((c) => [...w, ...c])).slice(0, MAX_WAYS);
    for (const classes of ways)
      if (classes.length) byClass.push({ classes, styles });
      else for (const id of styles) base.add(id);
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
  const tagStyles = new Map<unknown, string | null>();
  const tagStyle = (tag: unknown) => {
    if (!tagStyles.has(tag)) tagStyles.set(tag, typeof tag === 'string' ? elementTextStyle(state.tokens, texts, tag) : null);
    return tagStyles.get(tag);
  };
  const readNode = (n: GraphNode, into: Reads, ownDesign: boolean) => {
    if ('styles' in n) readValue(n.styles, into.styles);
    if (n.kind === 'instance') {
      into.inside.add(n.definitionId);
      readPlacement(n, into.styles);
    } else if (n.kind === 'text' && n.rich) helper('RichText.svelte', into);
    else if (n.kind === 'link') helper('Link.svelte', into);
    else if (n.kind === 'element' && n.carousel) helper('Carousel.svelte', into);
    else if (n.kind === 'repeat' && n.filter) into.classes.add('so-filter__pill');
    if (n.kind === 'text' && !n.rich && n.styles?.base?.textStyle === undefined) {
      // Drawn in the site's style for its tag, else, for a heading that follows its tag's default, in the theme's.
      const id = tagStyle(n.tag) ?? (ownDesign ? fallbackTextStyle(state.tokens, texts, n) : undefined);
      if (id && ids.has(id)) into.styles.add(id);
    }
  };
  /** What a placement names of its own: its style changes, for every item or one. */
  const readPlacement = (n: Extract<GraphNode, { kind: 'instance' }>, into: Set<string>) => {
    readValue(n.overrides, into);
    for (const styles of itemStyleRecords(n)) readValue(styles, into);
  };
  const readDesign = (def: ComponentDefinition): Reads => {
    const reads: Reads = {
      styles: new Set(),
      classes: new Set(),
      inside: new Set(Array.isArray(def.dependencies) ? def.dependencies : [])
    };
    for (const n of Object.values(def.tree?.nodes ?? {})) readNode(n, reads, def.owner === 'project');
    for (const { option } of variantOptions(def)) readValue(option.styles, reads.styles);
    if (def.kind === 'code' && def.source) {
      readText(def.source, reads.styles);
      for (const c of classNames) if (new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(def.source)) reads.classes.add(c);
      for (const specifier of importSpecifiers(def.source)) {
        const file = importedFile(specifier, defFile(def));
        const id = file && byFile.get(file);
        if (id) reads.inside.add(id);
        else if (file?.startsWith(`${RUNTIME_DIR}/`)) helper(file.slice(RUNTIME_DIR.length + 1), reads);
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
    for (const rule of byClass)
      if (rule.classes.every((c) => classes.has(c))) {
        rule.met = true;
        for (const s of rule.styles) styles.add(s);
      }
    sections.set(defId, withFollowed(styles));
    return styles;
  }

  /** Where each section that reads a style shows, by style and then by its design. */
  const found = new Map<string, Map<string, { name: string; places: Set<Shown> }>>([...ids].map((id) => [id, new Map()]));
  const add = (styles: Iterable<string>, def: ComponentDefinition, at: Shown) => {
    for (const id of styles) {
      const bySection = found.get(id)!;
      const known = bySection.get(def.id);
      if (known) known.places.add(at);
      else bySection.set(def.id, { name: def.name, places: new Set([at]) });
    }
  };
  for (const { owner, tree } of allTrees(state)) {
    if (owner.kind === 'component') continue;
    const shell = owner.kind === 'shell' ? shellShown(state, owner.id as ShellPart) : null;
    const everywhere = shell ? null : shownAt(state, owner);
    if (!shell && !everywhere) continue;
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance' || !Object.hasOwn(state.components, n.definitionId)) continue;
      const at = shell ? shell(n.id) : everywhere;
      if (!at) continue;
      const def = state.components[n.definitionId];
      add(yield* sectionReads(def.id), def, at);
      const own = new Set<string>();
      readPlacement(n, own);
      if (own.size) add(withFollowed(own), def, at);
    }
    yield;
  }
  // A store's own pages, each made from one design without placing it.
  if (hasStorefront(state.site))
    for (const kind of TEMPLATE_KINDS) {
      const at: Shown = { named: new Map(), every: new Map() };
      addStorefront(kind, at);
      const def = storefrontTemplate(state, kind);
      add(yield* sectionReads(def.id), def, at);
    }

  // A class of SiteOrigin Studio's own that no section is known to write may still be on any page.
  for (const rule of byClass)
    if (!rule.met && rule.classes.some((c) => c.startsWith('so-') && !HELPER_CLASSES.has(c))) for (const id of rule.styles) base.add(id);

  const out: Record<string, TextStyleReach> = {};
  for (const [id, bySection] of found) {
    const all = [...bySection.values()];
    const shown = all.length > MAX_SECTIONS ? all.slice(0, MAX_SECTIONS - 1) : all;
    const rest = all.slice(shown.length);
    out[id] = {
      sections: shown.map(({ name, places }) => ({ name, where: whereText(places) })),
      ...(rest.length ? { more: { count: rest.length, where: whereText(new Set(rest.flatMap(({ places }) => [...places]))) } } : {}),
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
