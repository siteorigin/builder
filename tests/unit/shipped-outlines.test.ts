/**
 * The outlines bundled themes' sections declare for the Markdown copies (`outline`, src/shared/section-outline.ts,
 * read by src/generator/shipped-outlines.ts: #1350, #3807) hold to each release's own markup: every text the markup marks for
 * the canvas (`data-so-text`) is in its outline, in the markup's order, inside the same parts, and a part styled one
 * item at a time repeats over the same list; the words an outline shows beyond those are the ones listed here for the
 * release, which it shows without a marker. A release that adds, moves or restyles marked words fails here until its
 * outline is brought along, and so does a new section, or a new bundled theme, until each section is given an outline
 * or a reason to have none.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'svelte/compiler';
import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  OutlineElement,
  OutlineNode,
  OutlineSlot,
  OwnerRef,
  ProjectState,
  SectionOutline
} from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import {
  bundledOutline,
  headingInMarkdownOnly,
  itemHeadingTag,
  outlineOf,
  shippedButtonsOutline,
  shippedOutline
} from '@generator/shipped-outlines';
import { documentMarkdown } from '@generator/llms';
import { pageHeadings, unlinkedButtons } from '@generator/checks';
import { makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { repeatedPartList } from '@shared/item-styles';
import { outlineProblems } from '@shared/section-outline';
import { slotIdent } from '@shared/component-names';
import { bundledRendering, rendersAsShipped } from '@engine/shipped-copy';
import { releaseAs, restorePacks, type ReleaseKind } from './fixtures/packs';

/** The bundled themes, as the app registers them. */
const bundledPacks = () => listThemes().filter((t) => t.source === 'bundled');

/** Foundation's sections read without an outline of their own, and why. */
const FOUNDATION_ELSEWHERE: Record<string, string> = {
  'shell.header': 'the shared header is no page’s content',
  'shell.footer': 'the shared footer is no page’s content',
  'shop.product-grid': 'its heading and lead are written by generator/markdown.ts; its products are read from the store as the page opens',
  'shop.product-card': 'its product is read from the store as the page opens',
  'shop.product-details': 'its product is read from the store as the page opens',
  'shop.collection-filters': 'controls of the product grid around it',
  'shop.product-gallery': 'pictures of the product around it, read as the page opens',
  'shop.variant-selector': 'controls of the product around it',
  'shop.price': 'the price of the product around it, read as the page opens',
  'shop.purchase': 'controls of the product around it',
  'layout.section': 'shows only what is placed in its slot',
  'layout.split': 'shows only what is placed in its slots',
  'data.table': 'written with its cells by generator/markdown.ts',
  'block.table': 'a table shown in full, read with its cells through generator/table-content.ts (#3450), not a design',
  'pricing.compare': 'written as a table by generator/markdown.ts',
  'pricing.menu': 'its items are grouped by category in generator/menu-section.ts',
  'content.schedule': 'its items are listed under a heading for each run of the same day in generator/schedule-section.ts',
  'media.video': 'written by generator/markdown.ts',
  'block.video': 'written by generator/markdown.ts',
  'media.map': 'written by generator/markdown.ts',
  'media.embed': 'written by generator/markdown.ts',
  'block.map': 'written by generator/markdown.ts',
  'block.embed': 'written by generator/markdown.ts',
  'media.audio': 'written by generator/markdown.ts',
  'block.audio': 'written by generator/markdown.ts',
  'contact.form': 'written by generator/markdown.ts',
  'block.signup': 'written by generator/markdown.ts'
};

/** Marked words Foundation's outlines leave out, each a decoration rather than what the section says. */
const FOUNDATION_LEFT_OUT: Record<string, string[]> = {
  // The title bar of the window frame drawn around the screenshot.
  'hero.screenshot': ['frameTitle'],
  // The initials drawn in place of a missing portrait.
  'block.testimonial': ['initials']
};

/**
 * The words Foundation's outlines show that the release shows without marking them for the canvas: rows worked out
 * from the site's pages and entries, a featured card, the tabs' labels, and the toggle's prices with their periods'
 * labels.
 */
const FOUNDATION_UNMARKED: Record<string, string[]> = {
  'features.bento': ['featured.title', 'featured.description', 'featured.linkLabel'],
  'tabs.showcase': ['tabs.label'],
  'pricing.toggle': ['monthlyLabel', 'plans.monthlyPrice', 'plans.monthlyNote', 'annualLabel', 'plans.annualPrice', 'plans.annualNote'],
  'content.pages': ['items.title', 'items.description'],
  'blog.featured': ['items.category', 'items.title', 'items.dateLabel', 'items.byline', 'items.excerpt'],
  'blog.posts': ['items.category', 'items.title', 'items.dateLabel', 'items.byline', 'items.excerpt']
};

/** Where Foundation's outlines read a marked text otherwise than its markup makes it, each for a reason given. */
const FOUNDATION_SENSES: Record<string, string[]> = {
  // A name is a link only while the person has a profile to go to: the outline's first branch is the name on its own.
  'team.grid': ['people.name link: undefined, the markup link'],
  // A picture's click follows its link (its `action`), which takes its caption there.
  'media.gallery': ['images.caption link: link, the markup undefined'],
  // A file's format shows on the tile beside its card, read as words of their own, not the card's link.
  'block.download': ['files.format link: undefined, the markup file']
};

/**
 * By bundled theme, what someone has read in its markup and accepted: the sections it reads without an outline and why,
 * the marked words its outlines leave out, and the words they show that its markup does not mark. Every bundled theme
 * is listed, for that release only.
 */
const ACCEPTED: Record<
  string,
  {
    elsewhere: Record<string, string>;
    leftOut: Record<string, string[]>;
    unmarked: Record<string, string[]>;
    senses: Record<string, string[]>;
  }
> = {
  foundation: { elsewhere: FOUNDATION_ELSEWHERE, leftOut: FOUNDATION_LEFT_OUT, unmarked: FOUNDATION_UNMARKED, senses: FOUNDATION_SENSES },
  'foundation-alt': {
    elsewhere: FOUNDATION_ELSEWHERE,
    leftOut: FOUNDATION_LEFT_OUT,
    unmarked: FOUNDATION_UNMARKED,
    senses: FOUNDATION_SENSES
  }
};

type AstNode = { type: string; start: number; end: number; [key: string]: unknown };
/**
 * What the page makes of a text: whether it is a heading, an item of a list, a quote, and where the link it is
 * (or is inside) goes, by the last name in the binding's path (`item.link` and `{ $item: 'link' }` are both `link`).
 */
type Sense = { heading: boolean; list: boolean; quote: boolean; link?: string };
type Marked = { path: string; parts: Set<string>; sense: Sense };
const NO_SENSE: Sense = { heading: false, list: false, quote: false };

/**
 * The texts a section's markup marks, in source order, each with the parts styled on it and around it, and the places
 * it renders a slot's content (`{@render slot_x?.()}`, or `{@render slot_x()}` inside `{#if slot_x}`), each named by the
 * snippet it renders (`@slot_x`, slotIdent). One rendered inside an `{#each}` or a snippet of the section's own, as often
 * as that renders, is named `@slot_x (repeated)`, which no outline places.
 */
function markedInMarkup(source: string): Marked[] {
  const ast = parse(source, { modern: true }) as unknown as { fragment: AstNode };
  const out: Marked[] = [];
  const partsOf = (n: AstNode): string[] => {
    const cls = ((n.attributes as AstNode[] | undefined) ?? []).find((a) => a.type === 'Attribute' && a.name === 'class');
    if (!cls || cls.value === true) return [];
    const text = source.slice(cls.start, cls.end);
    return [...text.matchAll(/so_o\?\.(\w+)/g), ...text.matchAll(/so_oi\?\.\[[^\]]+\]\?\.(\w+)/g)].map((m) => m[1]);
  };
  const markOf = (n: AstNode): string | undefined => {
    const attr = ((n.attributes as AstNode[] | undefined) ?? []).find((a) => a.type === 'Attribute' && a.name === 'data-so-text');
    if (!attr) return undefined;
    const m = /so_text\?\.\(\s*'([^']+)'/.exec(source.slice(attr.start, attr.end));
    if (!m) throw new Error(`An unreadable marker: ${source.slice(attr.start, attr.end)}`);
    return m[1];
  };
  /**
   * Where a link component goes, by the last name of what its `link` reads (`{link}` as well as `link={item.link}`).
   * A control that goes nowhere (`link={null}`, a tab or a step's picture) is no link, and neither is what it says.
   */
  const linkOf = (n: AstNode): string | null | undefined => {
    if (n.type !== 'Component' || n.name !== 'SoLink') return undefined;
    const attr = (n.attributes as AstNode[]).find((a) => a.type === 'Attribute' && a.name === 'link');
    const text = attr
      ? source
          .slice(attr.start, attr.end)
          .replace(/^(link=)?\{|\}$/g, '')
          .replace(/\s*\?\?\s*null$/, '')
          .trim()
      : 'null';
    return text === 'null' ? null : text.split(/\??\./).pop();
  };
  const senseOf = (n: AstNode, outer: Sense): Sense => ({
    heading: outer.heading || n.type === 'SvelteElement' || (n.type === 'RegularElement' && /^h[1-6]$/.test(String(n.name))),
    list: outer.list || (n.type === 'RegularElement' && n.name === 'li'),
    quote: outer.quote || (n.type === 'RegularElement' && n.name === 'blockquote'),
    link: ((l) => (l === undefined ? outer.link : (l ?? undefined)))(linkOf(n))
  });
  /** The slot snippet a `{@render}` calls (`slot_x`, optionally or not), if it calls one. */
  const rendered = (n: AstNode): string | undefined => {
    let call = n.expression as AstNode | undefined;
    if (call?.type === 'ChainExpression') call = call.expression as AstNode;
    const callee = call?.type === 'CallExpression' ? (call.callee as AstNode) : undefined;
    return callee?.type === 'Identifier' && String(callee.name).startsWith('slot_') ? String(callee.name) : undefined;
  };
  const walk = (n: unknown, parts: string[], sense: Sense, repeated = false) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return void n.forEach((c) => walk(c, parts, sense, repeated));
    const node = n as AstNode;
    let inner = parts;
    let within = sense;
    const slot = node.type === 'RenderTag' ? rendered(node) : undefined;
    if (slot) out.push({ path: `@${slot}${repeated ? ' (repeated)' : ''}`, parts: new Set(parts), sense });
    const repeats = repeated || node.type === 'EachBlock' || node.type === 'SnippetBlock';
    if (Array.isArray(node.attributes)) {
      inner = [...parts, ...partsOf(node)];
      within = senseOf(node, sense);
      const path = markOf(node);
      if (path) out.push({ path, parts: new Set(inner), sense: within });
    }
    for (const [k, v] of Object.entries(node))
      if (k !== 'attributes' && k !== 'metadata' && v && typeof v === 'object') walk(v, inner, within, repeats);
  };
  walk(ast.fragment, [], NO_SENSE);
  // The same text marked on each branch of a choice of tags (a heading's level) is one text the section shows.
  const same = (a: Marked, b: Marked) => a.path === b.path && a.parts.size === b.parts.size && [...a.parts].every((p) => b.parts.has(p));
  // A slot rendered twice is not: an outline places it once.
  return out.filter((m, i) => i === 0 || m.path.startsWith('@') || !same(m, out[i - 1]));
}

/** The texts a design shows, in tree order, each named as a marker names it, with the parts it sits in, and its slots as the markup's renders are (`@slot_x`). */
function shownInOutline(def: ComponentDefinition): Marked[] {
  const tree = def.tree!;
  const partOf = new Map(Object.entries(def.parts).map(([name, p]) => [p.nodeId, name]));
  const out: Marked[] = [];
  const named = (b: unknown, list: string | undefined): string | undefined => {
    const v = b as { $prop?: unknown; field?: unknown; $item?: unknown } | null;
    if (!v || typeof v !== 'object') return undefined;
    if (typeof v.$prop === 'string') return typeof v.field === 'string' ? `${v.$prop}.${v.field}` : v.$prop;
    if (typeof v.$item === 'string' && list) return `${list}.${v.$item}`;
    return undefined;
  };
  const lastName = (b: unknown): string | undefined => {
    const v = b as { $prop?: unknown; field?: unknown; $item?: unknown } | null;
    if (!v || typeof v !== 'object') return undefined;
    return String(typeof v.field === 'string' ? v.field : (v.$item ?? v.$prop));
  };
  const walk = (id: string, parts: string[], list: string | undefined, sense: Sense) => {
    const n: GraphNode = tree.nodes[id];
    const here = partOf.has(id) ? [...parts, partOf.get(id)!] : parts;
    const within: Sense = {
      // A heading in the page: its tag, the placement's choice of one, or an item's title, and never words only the Markdown reads as one.
      heading:
        sense.heading ||
        (!headingInMarkdownOnly(n) &&
          (!!itemHeadingTag(n, {}) || (n.kind === 'text' && (typeof n.tag !== 'string' || /^h[1-6]$/.test(n.tag))))),
      list: sense.list || (n.kind === 'element' && n.tag === 'li'),
      quote: sense.quote || ((n.kind === 'element' || n.kind === 'text') && n.tag === 'blockquote'),
      link: n.kind === 'link' ? lastName(n.link) : n.kind === 'element' && n.link !== undefined ? lastName(n.link) : sense.link
    };
    const path = n.kind === 'text' ? named(n.text, list) : n.kind === 'link' ? named(n.label, list) : undefined;
    if (path) out.push({ path, parts: new Set(here), sense: within });
    if (n.kind === 'slot') out.push({ path: `@${slotIdent(n.slot)}`, parts: new Set(here), sense: within });
    if (n.kind === 'element') for (const c of n.children) walk(c, here, list, within);
    if (n.kind === 'repeat') for (const c of n.children) walk(c, here, '$prop' in n.list ? n.list.$prop : list, within);
  };
  for (const r of tree.rootIds) walk(r, [], undefined, NO_SENSE);
  return out;
}

/**
 * Where an outline reads a marked text otherwise than the markup makes it (a heading, an item of a list, a quote, a
 * link and where it goes), for each marked text in order, against the first text the outline shows for it after the
 * one before, inside no part the markup does not put around it.
 */
function senseDifferences(marked: Marked[], shown: Marked[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const m of marked) {
    const found = shown.findIndex((s, i) => i >= at && s.path === m.path && [...s.parts].every((p) => m.parts.has(p)));
    if (found < 0) {
      out.push(`${m.path} is not shown`);
      continue;
    }
    const [mine, page] = [shown[found].sense, m.sense];
    for (const k of ['heading', 'list', 'quote', 'link'] as const)
      if (mine[k] !== page[k]) out.push(`${m.path} ${k}: ${String(mine[k])}, the markup ${String(page[k])}`);
    at = found + 1;
  }
  return out;
}

/**
 * The slots a section declares that its markup does not render exactly once, outside every `{#each}` and snippet of
 * its own: what its outline places once would not be what the page shows.
 */
const unrenderedSlots = (def: ComponentDefinition): string[] => {
  const marked = markedInMarkup(def.source ?? '').map((m) => m.path);
  return Object.keys(def.slots ?? {}).filter(
    (s) => marked.filter((p) => p === `@${slotIdent(s)}`).length !== 1 || marked.includes(`@${slotIdent(s)} (repeated)`)
  );
};

/** The parts styled on and around each path, over every place it shows. */
const partsByPath = (marked: Marked[]) => {
  const out: Record<string, string[]> = {};
  for (const m of marked) out[m.path] = [...new Set([...(out[m.path] ?? []), ...m.parts])].sort();
  return out;
};

/** A state no cached run tracks. */
const untracked: ProjectState = createStarterState('blank', 'Check', false);

const pack = (id: string) => {
  const theme = findTheme(id);
  if (!theme) throw new Error(`${id} is not registered.`);
  return theme;
};

/** Whether a section declares an outline it is read through (not one of its buttons alone). */
const outlined = (def: ComponentDefinition) => !!def.outline && !def.outline.buttonsOnly;

describe('the outlines bundled themes’ sections are read through for their Markdown', () => {
  it('lists what was accepted for every bundled theme, and only those', () => {
    expect(Object.keys(ACCEPTED).sort()).toEqual(
      bundledPacks()
        .map((t) => t.id)
        .sort()
    );
  });

  it.each(bundledPacks().map((t) => t.id))('gives each of %s’s sections an outline, or a reason to have none', (id) => {
    const { elsewhere } = ACCEPTED[id];
    const components = pack(id).components;
    const ids = components.map((c) => c.componentId);
    expect(components.filter((c) => !outlined(c) && !Object.hasOwn(elsewhere, c.componentId)).map((c) => c.componentId)).toEqual([]);
    expect(components.filter((c) => outlined(c) && Object.hasOwn(elsewhere, c.componentId)).map((c) => c.componentId)).toEqual([]);
    expect(Object.keys(elsewhere).filter((c) => !ids.includes(c))).toEqual([]);
    // Each bundled section is read through its outline, which places every slot it declares (outlineProblems), each
    // rendered once by its markup, where that renders it (below), an outline of its buttons alone included.
    for (const def of components) {
      expect(!!bundledOutline(untracked, def), def.componentId).toBe(outlined(def));
      expect(outlineProblems(def), def.componentId).toEqual([]);
      if (def.outline) expect(unrenderedSlots(def), `${def.componentId} declares slots its markup does not render once`).toEqual([]);
    }
  });

  const cases = bundledPacks().flatMap((t) => t.components.filter(outlined).map((def) => ({ id: t.id, componentId: def.componentId })));

  it('checks every outlined section of every bundled theme', () => {
    expect(cases.length).toBeGreaterThan(60);
  });

  it.each(cases)('$id’s $componentId shows its marked words in the release’s order, inside the same parts', ({ id, componentId }) => {
    const def = pack(id).components.find((c) => c.componentId === componentId)!;
    const outline = outlineOf(def)!;
    const skipped = ACCEPTED[id].leftOut[componentId] ?? [];
    const marked = markedInMarkup(def.source ?? '').filter((m) => !skipped.includes(m.path));
    const shown = shownInOutline(outline);
    expect(marked.length, `${componentId} marks no words`).toBeGreaterThan(0);
    // Every marked text, in order, among what the outline shows, each where it sits inside no part the markup does not
    // put around it (a part on a choice of two elements, such as a featured card's, is on one of them each).
    let at = 0;
    for (const m of marked) {
      const found = shown.findIndex((s, i) => i >= at && s.path === m.path && [...s.parts].every((p) => m.parts.has(p)));
      expect(found, `${componentId}: ${m.path} after ${shown[at - 1]?.path ?? 'the start'}`).toBeGreaterThanOrEqual(0);
      at = found + 1;
    }
    expect(senseDifferences(marked, shown).filter((d) => !(ACCEPTED[id].senses[componentId] ?? []).includes(d))).toEqual([]);
    for (const left of skipped) expect(shown.map((s) => s.path)).not.toContain(left);
    // Nothing else: no setting, and no words the release does not show.
    const known = new Set([...marked.map((m) => m.path), ...(ACCEPTED[id].unmarked[componentId] ?? [])]);
    expect(shown.map((s) => s.path).filter((p) => !known.has(p))).toEqual([]);
    const markedParts = partsByPath(marked);
    const shownParts = partsByPath(shown.filter((s) => Object.hasOwn(markedParts, s.path)));
    expect(shownParts).toEqual(markedParts);
    // A part the release styles one item at a time is read over the same list. Any other part a placement can only
    // style for every item (its item styles are refused, and the markup reads none), so its list here never matters.
    for (const [part, p] of Object.entries(def.parts))
      if (outline.tree!.nodes[p.nodeId] && repeatedPartList(def, part))
        expect(repeatedPartList(outline, part), `${componentId}.${part}`).toBe(repeatedPartList(def, part));
  });

  it('fails an outline that reads a heading, a list item, a quote or a link otherwise than the markup makes it', () => {
    const def = (componentId: string) => structuredClone(pack('foundation').components.find((c) => c.componentId === componentId)!);
    const differences = (d: ComponentDefinition, change: (nodes: Record<string, Record<string, unknown>>) => void) => {
      const tree = structuredClone(outlineOf(d)!.tree!);
      change(tree.nodes as unknown as Record<string, Record<string, unknown>>);
      return senseDifferences(markedInMarkup(d.source!), shownInOutline({ ...outlineOf(d)!, tree }));
    };
    const media = def('content.media');
    expect(differences(media, () => {})).toEqual([]);
    // The section's heading as a paragraph, and the button going where the text link goes.
    expect(differences(media, (n) => (n.heading.tag = 'p'))).toContain('heading heading: false, the markup true');
    expect(differences(media, (n) => (n.action.link = { $prop: 'link' }))).toContain('actionLabel link: link, the markup actionLink');
    // A point outside the list, and a testimonial's quote outside its blockquote.
    expect(differences(media, (n) => (n['md-point'].tag = 'div'))).toContain('points.text list: false, the markup true');
    const quotes = def('testimonials.grid');
    expect(differences(quotes, (n) => (n['featuredCard-quote'].tag = n['card-quote'].tag = 'div'))).toContain(
      'items.quote quote: false, the markup true'
    );
  });

  it('reads only a definition exactly as the app ships it, from the app’s own copy', () => {
    const def = pack('foundation').components.find((c) => c.componentId === 'faq.list')!;
    // Read from the app's own copy: its nodes, made once, whatever object the project holds.
    expect(shippedOutline(untracked, structuredClone(def))?.tree).toBe(outlineOf(def)!.tree);
    expect(shippedOutline(untracked, { ...structuredClone(def), source: `${def.source}\n<p>{heading}</p>` })).toBeUndefined();
    expect(shippedOutline(untracked, { ...structuredClone(def), owner: 'project' })).toBeUndefined();
    // Its code as shipped, and anything else changed: a property's default, or the outline it declares.
    const changed = structuredClone(def);
    changed.properties.heading = { ...changed.properties.heading, default: 'Something else' } as typeof changed.properties.heading;
    expect(shippedOutline(untracked, changed)).toBeUndefined();
    const redeclared = structuredClone(def);
    redeclared.outline = { root: { kind: 'text', id: 'root', tag: 'p', text: { $prop: 'lead' } } };
    expect(bundledOutline(untracked, redeclared)).toBeUndefined();
    expect(
      shippedOutline(
        untracked,
        pack('foundation').components.find((c) => c.componentId === 'data.table')!
      )
    ).toBeUndefined();
    // The comparison of plans is read through its buttons alone, never as an outline of the section.
    const compare = pack('foundation').components.find((c) => c.componentId === 'pricing.compare')!;
    expect(bundledOutline(untracked, compare)).toBeUndefined();
    expect(Object.keys(shippedButtonsOutline(untracked, compare)?.tree?.nodes ?? {})).toContain('md-planThree-action');
  });
});

describe('another bundled theme’s sections in the Markdown copies (#3807)', () => {
  /** Acme's sections, by the Foundation section whose code each one is, under component IDs of Acme's own. */
  const SECTIONS: Record<string, string> = { 'features.grid': 'cards.grid', 'testimonials.grid': 'quotes.wall' };
  /**
   * Another theme the app bundles, Acme, whose sections are Foundation's code under IDs of its own, declaring the
   * outlines `outlines` give them (by Acme's component ID), or Foundation's: nothing in SiteOrigin Studio names Acme or its
   * sections. `change` alters a section's definition as Acme ships it.
   */
  const acme = (
    kind: ReleaseKind = 'committed',
    outlines: Record<string, SectionOutline | undefined> = {},
    change: (def: ComponentDefinition) => void = () => {}
  ): ThemePack => {
    const foundation = findTheme('foundation')!;
    const components = foundation.components
      .filter((c) => Object.hasOwn(SECTIONS, c.componentId))
      .map((c) => {
        const def = structuredClone(c);
        const componentId = SECTIONS[c.componentId];
        const outline = Object.hasOwn(outlines, componentId) ? outlines[componentId] : def.outline;
        delete def.outline;
        const out: ComponentDefinition = {
          ...def,
          id: `acme.${componentId}`,
          componentId,
          provenance: { ...c.provenance, pack: 'acme', componentId },
          ...(outline ? { outline } : {})
        };
        change(out);
        return out;
      });
    return { ...foundation, id: 'acme', name: 'Acme', devOnly: undefined, ...releaseAs(kind), components };
  };
  /** A blank site with Acme's sections installed as installing copies them, both on the home page with words of their own. */
  function placed(pack: ThemePack, change: (def: ComponentDefinition) => ComponentDefinition = (d) => d) {
    let state = createStarterState('blank', 'Acme', false);
    state = {
      ...state,
      components: { ...state.components, ...Object.fromEntries(pack.components.map((c) => [c.id, change(structuredClone(c))])) }
    };
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const insert = (definitionId: string, props: Record<string, unknown>) => {
      state = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId, props }]).state;
    };
    insert('acme.cards.grid', {
      eyebrow: '',
      heading: 'Why Acme',
      headingLevel: 'h4',
      lead: 'Three reasons.',
      items: [
        {
          id: 'f1',
          title: 'Fast setup',
          description: 'Ready in a day.',
          linkLabel: 'How it works',
          link: { type: 'url', target: 'https://example.com/how' }
        },
        { id: 'f2', title: 'Kind support', description: 'People who answer.', linkLabel: '', link: { type: 'none', target: '' } }
      ]
    });
    insert('acme.quotes.wall', {
      eyebrow: '',
      heading: 'What clients say',
      lead: '',
      items: [{ id: 't1', quote: 'They rebuilt our site in a week.', name: 'Ann Lee', role: 'Owner', source: '', featured: false }]
    });
    return state;
  }
  const markdown = (state: ProjectState) => documentMarkdown(state, { kind: 'page', pageId: state.site.homePageId }, '/');
  const withPack = async (pack: ThemePack, run: () => void) => {
    try {
      registerPacks([...listThemes(), pack]);
      run();
    } finally {
      await restorePacks();
    }
  };

  it('writes their headings, lists, quotes and links in order, through the outlines Acme declares', async () => {
    await withPack(acme(), () => {
      const md = markdown(placed(acme()));
      // The section's heading at the level its placement chooses (one below the page's title), each card a list item titled by its own words.
      const order = [
        '\n##### Why Acme',
        'Three reasons.',
        '- **Fast setup**',
        'Ready in a day.',
        '[How it works](https://example.com/how)',
        '- **Kind support**',
        '### What clients say',
        '- > They rebuilt our site in a week.',
        'Ann Lee'
      ];
      let at = -1;
      for (const words of order) {
        const found = md.indexOf(words, at + 1);
        expect(found, `${words} after ${md.slice(Math.max(0, at - 40), at + 40)}\n\n${md}`).toBeGreaterThan(at);
        at = found;
      }
    });
  });

  it('leaves to its own code a section made unique, edited, declared otherwise, or from a theme the app does not bundle', async () => {
    await withPack(acme(), () => {
      expect(markdown(placed(acme()))).toContain('Fast setup');
      // Made the project's own, or its code edited: whatever it declares, what it shows is its code's.
      expect(markdown(placed(acme(), (d) => ({ ...d, owner: 'project' })))).not.toContain('Fast setup');
      expect(markdown(placed(acme(), (d) => ({ ...d, source: `${d.source}\n<p>{heading}</p>` })))).not.toContain('Fast setup');
      // The project's copy declaring another outline is not the release's: neither outline is read.
      const redeclared = markdown(
        placed(acme(), (d) => ({ ...d, outline: { root: { kind: 'text', id: 'root', tag: 'p', text: { $prop: 'heading' } } } }))
      );
      expect(redeclared).not.toContain('Fast setup');
      expect(redeclared).not.toContain('Why Acme');
      // Search and the checks still read only Foundation's sections, and only Foundation's renders as Foundation's.
      const state = placed(acme());
      const cards = state.components['acme.cards.grid'];
      expect(bundledOutline(state, cards)).toBeDefined();
      expect(shippedOutline(state, cards)).toBeUndefined();
      expect(shippedButtonsOutline(state, cards)).toBeUndefined();
      expect(bundledRendering(cards)).toBe(findTheme('acme')!.components.find((c) => c.id === cards.id));
      expect(rendersAsShipped(cards)).toBe(false);
    });
    // The same release installed, not bundled.
    await withPack(acme('unsigned'), () => expect(markdown(placed(acme('unsigned')))).not.toContain('Fast setup'));
    // Bundled without an outline: its words are its code's alone.
    const bare = acme('committed', { 'cards.grid': undefined });
    await withPack(bare, () => {
      const md = markdown(placed(bare));
      expect(md).not.toContain('Fast setup');
      expect(md).toContain('They rebuilt our site in a week.');
    });
  });

  it('forgets an outline read outside a cached run once the theme it came from is replaced', async () => {
    const def = acme().components.find((c) => c.componentId === 'cards.grid')!;
    await withPack(acme(), () => expect(bundledOutline(untracked, def)).toBeDefined());
    // Still bundled, still declaring an outline, but its code is no longer the project's.
    await withPack(
      acme('committed', {}, (d) => (d.source = `${d.source}\n<p>{lead}</p>`)),
      () => expect(bundledOutline(untracked, def)).toBeUndefined()
    );
  });
});

describe('a section whose outline places its slot (#6714)', () => {
  const SUPPLEMENT: OutlineNode = { kind: 'slot', id: 'supporting-block', slot: 'supplement' };
  /** The Split hero's copy column: its outline's `content` element. */
  const contentOf = (o: SectionOutline) => ((o.root as OutlineElement).children[0] as OutlineElement).children[0] as OutlineElement;
  const foundationHero = () => findTheme('foundation')!.components.find((c) => c.componentId === 'hero.split')!;
  const OUTLET = '{#if slot_supplement}{@render slot_supplement()}{/if}';
  /**
   * Foundation's Split hero as the release that adds its Supporting block gives it: the `supplement` slot rendered in
   * the copy column after the buttons (or, `before`, between its lead and its buttons), and placed there by its outline.
   */
  const slotted = (def: ComponentDefinition, before = false): ComponentDefinition => {
    const out = structuredClone(def);
    const end = '\t\t\t\t\t</div>\n\t\t\t\t{/if}\n\t\t\t</div>';
    const actions = '\t\t\t\t{#if hasActions}';
    if (!out.source?.includes(end) || !out.source.includes(actions) || !out.source.includes('\t\tso_text,\n'))
      throw new Error('The Split hero’s markup has changed: render its Supporting block where the release does.');
    out.source = out.source.replace('\t\tso_text,\n', '\t\tso_text,\n\t\tslot_supplement = undefined,\n');
    out.source = before
      ? out.source.replace(actions, `\t\t\t\t${OUTLET}\n${actions}`)
      : out.source.replace(end, `\t\t\t\t\t</div>\n\t\t\t\t{/if}\n\t\t\t\t${OUTLET}\n\t\t\t</div>`);
    out.slots = { supplement: { label: 'Supporting block' } } as ComponentDefinition['slots'];
    const copy = contentOf(out.outline!).children;
    copy.splice(before ? copy.findIndex((n) => n.id === 'actions') : copy.length, 0, structuredClone(SUPPLEMENT));
    return out;
  };

  it('holds the slot to where the markup renders it, in order and inside the same parts', () => {
    const hero = slotted(foundationHero());
    expect(outlineProblems(hero)).toEqual([]);
    const audit = (d: ComponentDefinition) => {
      const marked = markedInMarkup(d.source!);
      const shown = shownInOutline(outlineOf(d)!);
      const markedParts = partsByPath(marked);
      const shownParts = partsByPath(shown.filter((s) => Object.hasOwn(markedParts, s.path)));
      return [...senseDifferences(marked, shown), ...(JSON.stringify(shownParts) === JSON.stringify(markedParts) ? [] : ['parts differ'])];
    };
    expect(
      markedInMarkup(hero.source!)
        .map((m) => m.path)
        .slice(-3)
    ).toEqual(['primaryLabel', 'secondaryLabel', '@slot_supplement']);
    expect(audit(hero)).toEqual([]);
    expect(unrenderedSlots(hero)).toEqual([]);
    // Rendered unguarded, optionally, as well; and before the buttons, where its outline places it there too.
    const optional = { ...hero, source: hero.source!.replace(OUTLET, '{@render slot_supplement?.()}') };
    expect([...audit(optional), ...unrenderedSlots(optional)]).toEqual([]);
    expect(audit(slotted(foundationHero(), true))).toEqual([]);
    // A slot whose name is no identifier, rendered by the snippet the generator names for it.
    const dashed = structuredClone(hero);
    dashed.slots = { 'supporting-block': { label: 'Supporting block' } } as ComponentDefinition['slots'];
    (contentOf(dashed.outline!).children.at(-1) as OutlineSlot).slot = 'supporting-block';
    dashed.source = dashed.source!.replaceAll('slot_supplement', 'slot__supporting_block');
    expect(outlineProblems(dashed)).toEqual([]);
    expect([...audit(dashed), ...unrenderedSlots(dashed)]).toEqual([]);
    // Declared but not rendered, or rendered inside a list or a snippet of its own, as often as those render.
    expect(unrenderedSlots({ ...hero, source: hero.source!.replace(OUTLET, '') })).toEqual(['supplement']);
    for (const wrapped of [`{#each [1, 2] as _}${OUTLET}{/each}`, `{#snippet aside()}${OUTLET}{/snippet}`]) {
      const inside = { ...hero, source: hero.source!.replace(OUTLET, wrapped) };
      expect(unrenderedSlots(inside), wrapped).toEqual(['supplement']);
      expect(audit(inside), wrapped).toContain('@slot_supplement (repeated) is not shown');
    }
    // Placed before the heading: the markup renders it after the buttons.
    const early = structuredClone(hero);
    const copy = contentOf(early.outline!).children;
    copy.unshift(copy.pop()!);
    expect(audit(early)).toContain('@slot_supplement is not shown');
    // Placed beside the copy column rather than in it.
    const outside = structuredClone(hero);
    contentOf(outside.outline!).children.pop();
    ((outside.outline!.root as OutlineElement).children[0] as OutlineElement).children.push(structuredClone(SUPPLEMENT));
    expect(audit(outside)).toEqual(['parts differ']);
    // Rendered twice by the markup, which an outline cannot place.
    const twice = structuredClone(hero);
    twice.source = twice.source!.replace(OUTLET, `${OUTLET}${OUTLET}`);
    expect(audit(twice)).toContain('@slot_supplement is not shown');
    expect(unrenderedSlots(twice)).toEqual(['supplement']);
  });

  type Fill = 'none' | 'empty' | 'filled' | 'hidden';
  /**
   * A home page with a title, the Split hero (a heading at Heading 2, a linked button and one going nowhere) and a
   * paragraph after it. `fill` is what its Supporting block holds: nothing, as the hero is today (`none`, the slot not
   * declared), nothing as a slot (`empty`), a note with a Heading 4, words and a button going nowhere (`filled`), or
   * that note hidden at every size by its placement (`hidden`).
   */
  const page = (fill: Fill) => {
    const state = createStarterState('blank', 'Slots', false);
    const def = structuredClone(foundationHero());
    state.components = { ...state.components, [def.id]: def };
    const home = state.pages[state.site.homePageId];
    const hero: InstanceNode = {
      ...makeInstance(def, {
        eyebrow: '',
        heading: 'Rooms that work',
        headingLevel: 'h2',
        lead: 'We plan and furnish homes.',
        primaryLabel: 'Book a visit',
        primaryLink: { type: 'url', target: 'https://example.com/book' },
        secondaryLabel: 'See our rooms',
        secondaryLink: { type: 'none', target: '' }
      }),
      id: 'n_hero',
      ...(fill === 'filled' || fill === 'hidden' ? { slots: { supplement: ['n_note'] } } : {})
    };
    const nodes: Record<string, GraphNode> = {
      n_title: { id: 'n_title', kind: 'text', tag: 'h1', text: 'Studio' },
      n_hero: hero,
      n_after: { id: 'n_after', kind: 'text', tag: 'p', text: 'After the hero.' }
    };
    if (fill === 'filled' || fill === 'hidden')
      Object.assign(nodes, {
        n_note: {
          id: 'n_note',
          kind: 'element',
          tag: 'div',
          children: ['n_note_h', 'n_note_p', 'n_note_btn'],
          ...(fill === 'hidden' ? { styles: { base: { hidden: true } } } : {})
        },
        n_note_h: { id: 'n_note_h', kind: 'text', tag: 'h4', text: 'Opening hours' },
        n_note_p: { id: 'n_note_p', kind: 'text', tag: 'p', text: 'Open every weekday.' },
        n_note_btn: { id: 'n_note_btn', kind: 'link', link: { type: 'none', target: '' }, label: 'Call us', appearance: 'primary' }
      });
    home.nodes = nodes;
    home.rootIds = ['n_title', 'n_hero', 'n_after'];
    return state;
  };
  /** What the three readers make of the page: its Markdown, its own headings and their skips, and its buttons going nowhere. */
  const read = (state: ProjectState) => {
    const home = state.site.homePageId;
    const { outline, review } = pageHeadings(state, home);
    return {
      markdown: documentMarkdown(state, { kind: 'page', pageId: home }, '/'),
      headings: outline.filter((h) => h.owner.kind === 'page').map((h) => [h.level, h.text]),
      skips: review.skips,
      buttons: unlinkedButtons(state, state.pages[home]).map((b) => [b.nodeId, b.label])
    };
  };
  /** Foundation registered with its Split hero slotted, as the release adding the Supporting block will be. */
  const withSlottedFoundation = async (run: () => void, before = false) => {
    try {
      registerPacks(
        listThemes().map((t) =>
          t.id === 'foundation'
            ? { ...t, components: t.components.map((c) => (c.componentId === 'hero.split' ? slotted(c, before) : c)) }
            : t
        )
      );
      run();
    } finally {
      await restorePacks();
    }
  };

  /** Whether each of `order` is in `markdown` once, in that order. */
  const inOrder = (markdown: string, order: string[]) => {
    let at = -1;
    for (const words of order) {
      expect(markdown.split(words).length - 1, `${words} once`).toBe(1);
      const found = markdown.indexOf(words);
      expect(found, `${words} after ${markdown.slice(Math.max(0, at - 40), at + 1)}`).toBeGreaterThan(at);
      at = found;
    }
  };

  it('reads the slot’s content in place for the Markdown copies, the heading outline and the buttons going nowhere', async () => {
    const today = read(page('none'));
    expect(today.headings).toEqual([
      [1, 'Studio'],
      [2, 'Rooms that work']
    ]);
    expect(today.buttons).toEqual([['n_hero', 'See our rooms']]);
    await withSlottedFoundation(() => {
      const empty = page('empty');
      // Read through the outline, slot and all: not as code whose slots are walked after it.
      const def = empty.components[foundationHero().id];
      expect(bundledOutline(empty, def)?.tree?.nodes['supporting-block']).toEqual({
        id: 'supporting-block',
        kind: 'slot',
        slot: 'supplement'
      });
      expect(shippedButtonsOutline(empty, def)?.tree?.nodes['supporting-block']?.kind).toBe('slot');
      // Left empty: the section's own words exactly as today, nothing added.
      expect(read(empty)).toEqual(today);

      // Filled: the section's words and the note's, in the markup's order, each once, before what follows the section.
      const filled = read(page('filled'));
      inOrder(filled.markdown, [
        'Rooms that work',
        'We plan and furnish homes.',
        '[Book a visit](https://example.com/book)',
        'Opening hours',
        'Open every weekday.',
        'After the hero.'
      ]);
      // The note's heading at its own level under the section's, which skips one.
      expect(filled.headings).toEqual([
        [1, 'Studio'],
        [2, 'Rooms that work'],
        [4, 'Opening hours']
      ]);
      expect(filled.skips).toEqual([{ index: 2, after: 2, suggest: 3 }]);
      expect(filled.buttons).toEqual([
        ['n_hero', 'See our rooms'],
        ['n_note_btn', 'Call us']
      ]);

      // Hidden by its placement: the section's words and headings alone. Its button is still one going nowhere, as the
      // same button hidden anywhere on the page is: that check reads no visibility.
      const hidden = read(page('hidden'));
      expect(hidden.markdown).toBe(today.markdown);
      expect(hidden.headings).toEqual(today.headings);
      expect(hidden.skips).toEqual([]);
      expect(hidden.buttons).toEqual(filled.buttons);
    });
  });

  it('reads the slot where the markup renders it inside the section, not after the section’s own words', async () => {
    // The outlet between the lead and the buttons: the note's words and its button come before the hero's buttons.
    await withSlottedFoundation(() => {
      const filled = read(page('filled'));
      inOrder(filled.markdown, [
        'Rooms that work',
        'We plan and furnish homes.',
        'Opening hours',
        'Open every weekday.',
        '[Book a visit](https://example.com/book)',
        'After the hero.'
      ]);
      expect(filled.headings).toEqual([
        [1, 'Studio'],
        [2, 'Rooms that work'],
        [4, 'Opening hours']
      ]);
      expect(filled.buttons).toEqual([
        ['n_note_btn', 'Call us'],
        ['n_hero', 'See our rooms']
      ]);
      expect(read(page('empty'))).toEqual(read(page('none')));
    }, true);
  });
});
