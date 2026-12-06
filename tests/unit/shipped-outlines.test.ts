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
import type { ComponentDefinition, GraphNode, OwnerRef, ProjectState, SectionOutline } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { bundledOutline, outlineOf, shippedButtonsOutline, shippedOutline } from '@generator/shipped-outlines';
import { documentMarkdown } from '@generator/llms';
import { applyOperations } from '@engine/apply';
import { repeatedPartList } from '@shared/item-styles';
import { outlineProblems } from '@shared/section-outline';
import { restorePacks } from './fixtures/packs';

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

/**
 * By bundled theme, what someone has read in its markup and accepted: the sections it reads without an outline and why,
 * the marked words its outlines leave out, and the words they show that its markup does not mark. Every bundled theme
 * is listed, for that release only.
 */
const ACCEPTED: Record<string, { elsewhere: Record<string, string>; leftOut: Record<string, string[]>; unmarked: Record<string, string[]> }> = {
  foundation: { elsewhere: FOUNDATION_ELSEWHERE, leftOut: FOUNDATION_LEFT_OUT, unmarked: FOUNDATION_UNMARKED },
  'foundation-alt': { elsewhere: FOUNDATION_ELSEWHERE, leftOut: FOUNDATION_LEFT_OUT, unmarked: FOUNDATION_UNMARKED }
};

type AstNode = { type: string; start: number; end: number; [key: string]: unknown };
type Marked = { path: string; parts: Set<string> };

/** The texts a section's markup marks, in source order, each with the parts styled on it and around it. */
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
  const walk = (n: unknown, parts: string[]) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return void n.forEach((c) => walk(c, parts));
    const node = n as AstNode;
    let inner = parts;
    if (Array.isArray(node.attributes)) {
      inner = [...parts, ...partsOf(node)];
      const path = markOf(node);
      if (path) out.push({ path, parts: new Set(inner) });
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'attributes' && k !== 'metadata' && v && typeof v === 'object') walk(v, inner);
  };
  walk(ast.fragment, []);
  // The same text marked on each branch of a choice of tags (a heading's level) is one text the section shows.
  const same = (a: Marked, b: Marked) => a.path === b.path && a.parts.size === b.parts.size && [...a.parts].every((p) => b.parts.has(p));
  return out.filter((m, i) => i === 0 || !same(m, out[i - 1]));
}

/** The texts a design shows, in tree order, each named as a marker names it, with the parts it sits in. */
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
  const walk = (id: string, parts: string[], list: string | undefined) => {
    const n: GraphNode = tree.nodes[id];
    const here = partOf.has(id) ? [...parts, partOf.get(id)!] : parts;
    const path = n.kind === 'text' ? named(n.text, list) : n.kind === 'link' ? named(n.label, list) : undefined;
    if (path) out.push({ path, parts: new Set(here) });
    if (n.kind === 'element') for (const c of n.children) walk(c, here, list);
    if (n.kind === 'repeat') for (const c of n.children) walk(c, here, '$prop' in n.list ? n.list.$prop : list);
  };
  for (const r of tree.rootIds) walk(r, [], undefined);
  return out;
}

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
    expect(Object.keys(ACCEPTED).sort()).toEqual(bundledPacks().map((t) => t.id).sort());
  });

  it.each(bundledPacks().map((t) => t.id))('gives each of %s’s sections an outline, or a reason to have none', (id) => {
    const { elsewhere } = ACCEPTED[id];
    const components = pack(id).components;
    const ids = components.map((c) => c.componentId);
    expect(components.filter((c) => !outlined(c) && !Object.hasOwn(elsewhere, c.componentId)).map((c) => c.componentId)).toEqual([]);
    expect(components.filter((c) => outlined(c) && Object.hasOwn(elsewhere, c.componentId)).map((c) => c.componentId)).toEqual([]);
    expect(Object.keys(elsewhere).filter((c) => !ids.includes(c))).toEqual([]);
    // Each bundled section is read through its outline, and none of them has slots an outline would have to show.
    for (const def of components) {
      expect(!!bundledOutline(untracked, def), def.componentId).toBe(outlined(def));
      if (def.outline) expect(Object.keys(def.slots ?? {}), def.componentId).toEqual([]);
      expect(outlineProblems(def), def.componentId).toEqual([]);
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
    for (const left of skipped) expect(shown.map((s) => s.path)).not.toContain(left);
    // Nothing else: no setting, and no words the release does not show.
    const known = new Set([...marked.map((m) => m.path), ...(ACCEPTED[id].unmarked[componentId] ?? [])]);
    expect(shown.map((s) => s.path).filter((p) => !known.has(p))).toEqual([]);
    const markedParts = partsByPath(marked);
    const shownParts = partsByPath(shown.filter((s) => Object.hasOwn(markedParts, s.path)));
    expect(shownParts).toEqual(markedParts);
    // A part the release styles one item at a time is read over the same list. Any other part a placement can only
    // style for every item (its item styles are refused, and the markup reads none), so its list here never matters.
    for (const [part, p] of Object.entries(def.parts)) if (outline.tree!.nodes[p.nodeId] && repeatedPartList(def, part)) expect(repeatedPartList(outline, part), `${componentId}.${part}`).toBe(repeatedPartList(def, part));
  });

  it('reads only a definition exactly as the app ships it, from the app’s own copy', () => {
    const def = pack('foundation').components.find((c) => c.componentId === 'faq.list')!;
    expect(shippedOutline(untracked, structuredClone(def))?.tree).toBeDefined();
    expect(shippedOutline(untracked, { ...structuredClone(def), source: `${def.source}\n<p>{heading}</p>` })).toBeUndefined();
    expect(shippedOutline(untracked, { ...structuredClone(def), owner: 'project' })).toBeUndefined();
    // Its code as shipped, and anything else changed: a property's default, or the outline it declares.
    const changed = structuredClone(def);
    changed.properties.heading = { ...changed.properties.heading, default: 'Something else' } as typeof changed.properties.heading;
    expect(shippedOutline(untracked, changed)).toBeUndefined();
    const redeclared = structuredClone(def);
    redeclared.outline = { root: { kind: 'text', id: 'root', tag: 'p', text: { $prop: 'lead' } } };
    expect(bundledOutline(untracked, redeclared)).toBeUndefined();
    expect(shippedOutline(untracked, pack('foundation').components.find((c) => c.componentId === 'data.table')!)).toBeUndefined();
    // The comparison of plans is read through its buttons alone, never as an outline of the section.
    const compare = pack('foundation').components.find((c) => c.componentId === 'pricing.compare')!;
    expect(bundledOutline(untracked, compare)).toBeUndefined();
    expect(Object.keys(shippedButtonsOutline(untracked, compare)?.tree?.nodes ?? {})).toContain('md-planThree-action');
  });
});

describe('another bundled theme’s sections in the Markdown copies (#3807)', () => {
  const SECTIONS = ['features.grid', 'testimonials.grid'];
  /**
   * Another theme the app bundles, Acme, whose sections are Foundation's code under its own IDs, declaring the outlines
   * `outlines` give them: nothing in the Builder names Acme or its sections.
   */
  const acme = (source: ThemePack['source'] = 'bundled', outlines: Record<string, SectionOutline | undefined> = {}): ThemePack => {
    const foundation = findTheme('foundation')!;
    const components = foundation.components
      .filter((c) => SECTIONS.includes(c.componentId))
      .map((c) => {
        const def = structuredClone(c);
        const outline = Object.hasOwn(outlines, c.componentId) ? outlines[c.componentId] : def.outline;
        delete def.outline;
        return { ...def, id: `acme.${c.componentId}`, provenance: { ...c.provenance, pack: 'acme' }, ...(outline ? { outline } : {}) };
      });
    return { ...foundation, id: 'acme', name: 'Acme', devOnly: undefined, source, components };
  };
  /** A blank site with Acme's sections installed as installing copies them, both on the home page with words of their own. */
  function placed(pack: ThemePack, change: (def: ComponentDefinition) => ComponentDefinition = (d) => d) {
    let state = createStarterState('blank', 'Acme', false);
    state = { ...state, components: { ...state.components, ...Object.fromEntries(pack.components.map((c) => [c.id, change(structuredClone(c))])) } };
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const insert = (definitionId: string, props: Record<string, unknown>) => {
      state = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId, props }]).state;
    };
    insert('acme.features.grid', {
      eyebrow: '',
      heading: 'Why Acme',
      lead: 'Three reasons.',
      items: [
        { id: 'f1', title: 'Fast setup', description: 'Ready in a day.', linkLabel: 'How it works', link: { type: 'url', target: 'https://example.com/how' } },
        { id: 'f2', title: 'Kind support', description: 'People who answer.', linkLabel: '', link: { type: 'none', target: '' } }
      ]
    });
    insert('acme.testimonials.grid', { eyebrow: '', heading: 'What clients say', lead: '', items: [{ id: 't1', quote: 'They rebuilt our site in a week.', name: 'Ann Lee', role: 'Owner', source: '', featured: false }] });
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
      // The section's heading at the level its placement chooses, each card a list item titled by its own words.
      const order = ['### Why Acme', 'Three reasons.', '- **Fast setup**', 'Ready in a day.', '[How it works](https://example.com/how)', '- **Kind support**', '### What clients say', '- > They rebuilt our site in a week.', 'Ann Lee'];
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
      // The project's copy declaring another outline is not the release's.
      expect(markdown(placed(acme(), (d) => ({ ...d, outline: { root: { kind: 'text', id: 'root', tag: 'p', text: { $prop: 'heading' } } } })))).not.toContain('Fast setup');
      // Search and the checks still read only Foundation's sections.
      const state = placed(acme());
      expect(bundledOutline(state, state.components['acme.features.grid'])).toBeDefined();
      expect(shippedOutline(state, state.components['acme.features.grid'])).toBeUndefined();
    });
    // The same release installed, not bundled.
    await withPack(acme('installed'), () => expect(markdown(placed(acme('installed')))).not.toContain('Fast setup'));
    // Bundled without an outline: its words are its code's alone.
    const bare = acme('bundled', { 'features.grid': undefined });
    await withPack(bare, () => {
      const md = markdown(placed(bare));
      expect(md).not.toContain('Fast setup');
      expect(md).toContain('They rebuilt our site in a week.');
    });
  });

  it('forgets an outline read outside a cached run once the theme it came from is replaced', async () => {
    const def = acme().components.find((c) => c.componentId === 'features.grid')!;
    await withPack(acme(), () => expect(bundledOutline(untracked, def)).toBeDefined());
    await withPack(acme('installed'), () => expect(bundledOutline(untracked, def)).toBeUndefined());
  });
});
