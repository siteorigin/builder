import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { InstanceNode, NodeTree, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { anchorsInUse, shellFor, shellMenu, shellMenus } from '@engine/tree';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { languageSwitch, nativeLanguageName } from '@generator/language-switcher';
import { pageIds, pageTrees, publicationPlan } from '@generator/checks';
import { shellMarkFor, shellMarkOf, shownShellRoots } from '@shared/shell-languages';
import { pageShowing, pagesShowing } from '@shared/page-shell';
import { duplicateIdDiagnostics } from '@pipeline/accessibility';
import { projectSummary } from '@agent/context';

const LAYOUT = 'src/routes/+layout.svelte';
const header = { kind: 'shell' as const, id: 'header' };
const footer = { kind: 'shell' as const, id: 'footer' };
type Ops = Parameters<typeof applyOperations>[1];
const apply = (s: ProjectState, ...ops: Ops) => applyOperations(s, ops).state;
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;
const headerOf = (s: ProjectState) => s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
const node = (tree: NodeTree, id: string) => tree.nodes[id] as InstanceNode;
const labels = (n: InstanceNode) => (n.props.links as Array<{ label: string }>).map((l) => l.label);

/** The business starter with About translated into Spanish (/es/sobre/) and Arabic (/ar/about/), and Home into Spanish. */
function trilingual(): { s: ProjectState; about: string; es: string; ar: string; home: string; esHome: string } {
  let s = createStarterState('business', 'Test Studio', false);
  const about = byTitle(s, 'About').id;
  const home = s.site.homePageId;
  const dup = (title: string, from: string) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: from, title }]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const es = dup('Sobre nosotros', about);
  s = apply(s, { type: 'page.update', pageId: es, route: '/es/sobre/', language: 'es', linkTranslationTo: about });
  const ar = dup('من نحن', about);
  s = apply(s, { type: 'page.update', pageId: ar, route: '/ar/about/', language: 'ar', linkTranslationTo: about });
  const esHome = dup('Inicio', home);
  s = apply(s, { type: 'page.update', pageId: esHome, route: '/es/', language: 'es', linkTranslationTo: home });
  return { s, about, es, ar, home, esHome };
}

/** trilingual() with a Spanish header of its own whose menu and action are translated. */
function withSpanishHeader() {
  const t = trilingual();
  const res = applyOperations(t.s, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
  const [copy] = (res.results[0] as { nodeIds: string[] }).nodeIds;
  const s = apply(
    res.state,
    {
      type: 'instance.setProp',
      owner: header,
      nodeId: copy,
      prop: 'links',
      value: [
        { label: 'Inicio', link: { type: 'page', target: t.esHome } },
        { label: 'Sobre nosotros', link: { type: 'page', target: t.es } }
      ]
    },
    { type: 'instance.setProp', owner: header, nodeId: copy, prop: 'ctaLabel', value: 'Reservar' }
  );
  return { ...t, s, copy };
}

describe('which version of a shared part a language shows', () => {
  it('picks the same code, then the same language, then its primary language, else the unmarked one', () => {
    expect(shellMarkFor(['es', 'ar'], 'es', 'en')).toBe('es');
    expect(shellMarkFor(['es', 'ar'], 'ES', 'en')).toBe('es');
    expect(shellMarkFor(['es', 'es-mx'], 'es-MX', 'en')).toBe('es-mx');
    // The same code before another code of the same language.
    expect(shellMarkFor(['iw', 'he'], 'he', 'en')).toBe('he');
    expect(shellMarkFor(['es'], 'es-MX', 'en')).toBe('es');
    expect(shellMarkFor(['he'], 'iw', 'en')).toBe('he');
    expect(shellMarkFor(['es'], 'en', 'en')).toBe('');
    expect(shellMarkFor([], 'es', 'en')).toBe('');
  });

  it("keeps the site's own language on the unmarked nodes unless one is marked with it", () => {
    // A site in pt-BR keeps its header beside one for pages in pt.
    expect(shellMarkFor(['pt'], 'pt-BR', 'pt-BR')).toBe('');
    expect(shellMarkFor(['pt'], 'pt', 'pt-BR')).toBe('pt');
    expect(shellMarkFor(['pt-br'], 'pt-BR', 'pt-BR')).toBe('pt-br');
    // Another region of the site's language still falls back to its primary language's own.
    expect(shellMarkFor(['pt'], 'pt-PT', 'pt-BR')).toBe('pt');
  });

  it('shows a language its own top-level nodes and every other language the unmarked ones', () => {
    const tree: NodeTree = {
      rootIds: ['a', 'b', 'c'],
      nodes: {
        a: { id: 'a', kind: 'element', tag: 'div', children: ['a1'] },
        a1: { id: 'a1', kind: 'text', tag: 'p', text: 'Hi' } as never,
        b: { id: 'b', kind: 'element', tag: 'div', children: ['b1'], language: 'es' },
        b1: { id: 'b1', kind: 'text', tag: 'p', text: 'Hola' } as never,
        c: { id: 'c', kind: 'instance', definitionId: 'x', props: {}, slots: { content: ['c1'] }, language: 'es' } as never,
        c1: { id: 'c1', kind: 'text', tag: 'p', text: 'Adiós' } as never
      }
    };
    expect(shownShellRoots(tree, 'es', 'en')).toEqual(['b', 'c']);
    expect(shownShellRoots(tree, 'fr', 'en')).toEqual(['a']);
    expect(shellFor(tree, 'fr', 'en')).toEqual({ rootIds: ['a'], nodes: { a: tree.nodes.a, a1: tree.nodes.a1 } });
    // Every node under the version's top-level nodes, in a placement's slot too.
    expect(Object.keys(shellFor(tree, 'es', 'en').nodes).sort()).toEqual(['b', 'b1', 'c', 'c1']);
    expect(shellMarkOf(tree, 'a1')).toBe('');
    expect(shellMarkOf(tree, 'c1')).toBe('es');
    expect(shellMarkOf(tree, 'c')).toBe('es');
    expect(shellMarkOf(tree, 'zz')).toBeUndefined();
  });
});

describe('shell.localize and shell.unlocalize', () => {
  it('copies what the language shows now, with new IDs and kept anchors, marked with the language', () => {
    const { s: base } = trilingual();
    const s0 = apply(base, {
      type: 'node.setContent',
      owner: footer,
      nodeId: base.site.shell.footer.rootIds[0],
      field: 'anchor',
      value: 'contact'
    } as never);
    const res = applyOperations(s0, [{ type: 'shell.localize', part: 'footer', language: 'ES' }]);
    const s = res.state;
    const { nodeIds } = res.results[0] as { nodeIds: string[] };
    const original = s0.site.shell.footer.rootIds[0];
    expect(nodeIds).toHaveLength(1);
    expect(nodeIds[0]).not.toBe(original);
    expect(s.site.shell.footer.rootIds).toEqual([original, nodeIds[0]]);
    const copy = node(s.site.shell.footer, nodeIds[0]);
    expect(copy.language).toBe('es');
    expect(copy.anchor).toBe('contact');
    expect(copy.props).toEqual(expect.objectContaining({ tagline: node(s0.site.shell.footer, original).props.tagline }));
    // List items get IDs of their own, so editing one language's links never reaches another's.
    const ids = (n: InstanceNode) => (n.props.links as Array<{ id: string }>).map((l) => l.id);
    expect(ids(copy).some((id) => ids(node(s0.site.shell.footer, original)).includes(id))).toBe(false);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    // A Spanish page shows the copy, every other page the original.
    expect(
      pageTrees(s, byTitle(s, 'Sobre nosotros')).find((t) => t.owner.kind === 'shell' && t.owner.id === 'footer')!.tree.rootIds
    ).toEqual(nodeIds);
    expect(pageTrees(s, byTitle(s, 'About')).find((t) => t.owner.kind === 'shell' && t.owner.id === 'footer')!.tree.rootIds).toEqual([
      original
    ]);
    // The kept anchor is no duplicate on any page, and can be set again on the copy.
    for (const p of Object.values(s.pages)) expect(duplicateIdDiagnostics(s, p)).toEqual([]);
    expect(anchorsInUse(s, footer, nodeIds[0]).has('contact')).toBe(false);
    expect(anchorsInUse(s, footer, original).has('contact')).toBe(false);
    expect(anchorsInUse(s, { kind: 'page', id: byTitle(s, 'About').id }).has('contact')).toBe(true);
  });

  it('refuses the site language, a language no page is in, and a second version for one language', () => {
    const { s } = trilingual();
    expect(() => applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'en' }])).toThrow(/site's language/);
    expect(() => applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'fr' }])).toThrow(
      /No page or collection is in French/
    );
    expect(() => applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'not a code' }])).toThrow();
    const once = apply(s, { type: 'shell.localize', part: 'header', language: 'es' });
    expect(() => applyOperations(once, [{ type: 'shell.localize', part: 'header', language: 'es' }])).toThrow(
      /already has a version of its own for Spanish/
    );
  });

  it('copies the version a regional language shows, and removes a version whole', () => {
    const { s, copy } = withSpanishHeader();
    const mx = applyOperations(s, [{ type: 'page.create', title: 'Contacto MX' }]);
    const page = (mx.results[0] as { pageId: string }).pageId;
    const res = applyOperations(apply(mx.state, { type: 'page.update', pageId: page, language: 'es-MX' }), [
      { type: 'shell.localize', part: 'header', language: 'es-MX' }
    ]);
    const [mexican] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    // From the Spanish header es-MX pages showed, not the default one.
    expect(labels(node(res.state.site.shell.header, mexican))).toEqual(labels(node(s.site.shell.header, copy)));
    expect(node(res.state.site.shell.header, mexican).language).toBe('es-mx');
    const back = apply(res.state, { type: 'shell.unlocalize', part: 'header', language: 'es' });
    expect(back.site.shell.header.rootIds).toEqual([headerOf(s).id, mexican]);
    expect(Object.hasOwn(back.site.shell.header.nodes, copy)).toBe(false);
    expect(() => applyOperations(back, [{ type: 'shell.unlocalize', part: 'header', language: 'es' }])).toThrow(/no version of its own/);
  });

  it('keeps what moves in the language it showed in, and a new component placed for it', () => {
    const { s, copy } = withSpanishHeader();
    const moved = apply(s, { type: 'node.move', owner: header, nodeId: copy, parentId: null, index: 0 });
    expect(moved.site.shell.header.rootIds[0]).toBe(copy);
    expect(node(moved.site.shell.header, copy).language).toBe('es');
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: header, nodeId: copy, name: 'Spanish header' }]);
    const placed = made.state.site.shell.header.rootIds.find((id) => id !== headerOf(s).id)!;
    expect(made.state.site.shell.header.nodes[placed].language).toBe('es');
    const def = Object.values(made.state.components).find((d) => d.name === 'Spanish header')!;
    expect(Object.values(def.tree!.nodes).some((n) => Object.hasOwn(n, 'language'))).toBe(false);
    expect(validateState(made.state).filter((d) => d.code?.startsWith('SHELL_LANGUAGE'))).toEqual([]);
  });

  it('reports a language mark anywhere but a top-level node of the shell, and one that is not a lower-case code', () => {
    const { s } = trilingual();
    const page = byTitle(s, 'About');
    const broken = structuredClone(s);
    broken.pages[page.id].nodes[page.rootIds[0]].language = 'es';
    headerOf(broken).language = 'ES';
    const codes = validateState(broken)
      .filter((d) => d.code?.startsWith('SHELL_LANGUAGE'))
      .map((d) => d.code);
    expect(codes.sort()).toEqual(['SHELL_LANGUAGE_INVALID', 'SHELL_LANGUAGE_MISPLACED']);
  });
});

describe('each language its own menu', () => {
  it('finds the menu a language shows, and every menu', () => {
    const { s, copy } = withSpanishHeader();
    expect(shellMenu(s, 'header')!.node.id).toBe(headerOf(s).id);
    expect(shellMenu(s, 'header', 'es')!.node.id).toBe(copy);
    expect(shellMenu(s, 'header', 'ar')!.node.id).toBe(headerOf(s).id);
    expect(shellMenus(s, 'header').map((m) => [m.node.id, m.language])).toEqual([
      [headerOf(s).id, undefined],
      [copy, 'es']
    ]);
  });

  it("takes a deleted page's links out of every language's menu", () => {
    const { s, copy, es, about } = withSpanishHeader();
    const next = apply(s, { type: 'page.remove', pageId: es, replacementPageId: about });
    expect(labels(node(next.site.shell.header, copy))).toEqual(['Inicio']);
  });

  it("keeps every language's menu in page order while the menu follows the pages", () => {
    const { s: base, copy, es, esHome } = withSpanishHeader();
    // Sobre nosotros at the top level, so it can be listed before Inicio: a page inside Inicio always follows it (#2716).
    const s = apply(
      base,
      { type: 'site.update', headerMenuOrder: 'follow' },
      { type: 'page.update', pageId: es, route: '/sobre-nosotros/' }
    );
    // Sobre nosotros comes before Inicio in the page order: the Spanish menu follows.
    const order = [...s.site.pageOrder.filter((id) => id !== esHome && id !== es), es, esHome];
    const moved = apply(s, { type: 'page.reorder', pageIds: order });
    expect(labels(node(moved.site.shell.header, copy))).toEqual(['Sobre nosotros', 'Inicio']);
    // And its links can't be moved by hand, as the default menu's can't.
    const first = (node(moved.site.shell.header, copy).props.links as Array<{ id: string }>)[0].id;
    expect(() =>
      applyOperations(moved, [{ type: 'instance.listMove', owner: header, nodeId: copy, prop: 'links', itemId: first, index: 1 }])
    ).toThrow(/follows the page order/);
  });

  it('opens a node of a language version on a page in that language', () => {
    const { s, copy, es } = withSpanishHeader();
    expect(pagesShowing(s, 'header', copy).every((p) => p.language === 'es')).toBe(true);
    expect(pageShowing(s, 'header', byTitle(s, 'About').id, copy)).toBe(pagesShowing(s, 'header', copy)[0].id);
    expect(pageShowing(s, 'header', es, copy)).toBe(es);
    expect(pageShowing(s, 'header', es, headerOf(s).id)).not.toBe(es);
  });
});

describe('the layout with a language version and the language switcher', () => {
  it("shows each language's own header by the page's language, the default one elsewhere", () => {
    const { s, copy } = withSpanishHeader();
    for (const instrument of [false, true]) {
      const layout = generateProject(s, { instrument }).get(LAYOUT)!;
      expect(layout).toContain('{#if shellHeaderLanguage === "es"}');
      expect(layout).toMatch(/const shellHeaderLanguages = \{"es":"es"\};/);
      expect(layout).toContain('"Reservar"');
      expect(layout.indexOf('"Reservar"')).toBeLessThan(layout.indexOf('{:else}'));
      expect(layout).not.toContain('shellFooterLanguage');
      expect(() => compile(layout, { generate: 'server', filename: LAYOUT, runes: true })).not.toThrow();
      expect(() => compile(layout, { generate: 'client', filename: LAYOUT, runes: true })).not.toThrow();
    }
    // The copy's own words never reach the default header's branch.
    const layout = generateProject(s).get(LAYOUT)!;
    expect(layout.slice(layout.indexOf('{:else}'))).not.toContain('"Reservar"');
    expect(node(s.site.shell.header, copy).props.ctaLabel).toBe('Reservar');
  });

  it('shows a version of its own on a site whose language it is, and none of another', () => {
    const { s: tri } = withSpanishHeader();
    // Every page in Spanish, the site's language too: a site in one language shows the version its language picks.
    const spanish = structuredClone(tri);
    spanish.site.language = 'es';
    for (const p of Object.values(spanish.pages)) delete p.language;
    const one = generateProject(spanish).get(LAYOUT)!;
    expect(one).not.toContain('shellHeaderLanguage');
    expect(one).toContain('"Reservar"');
    const english = structuredClone(tri);
    for (const p of Object.values(english.pages)) delete p.language;
    expect(generateProject(english).get(LAYOUT)!).not.toContain('"Reservar"');
  });

  it("links each page to its translations, else to each language's Home, named in their own language", () => {
    const { s, about, es, ar, esHome, home } = trilingual();
    const sw = languageSwitch(s, new Set())!;
    const route = (id: string) => '/' + s.pages[id].route.replace(/^\/|\/$/g, '');
    const rows = (key: string) => sw.routes[key].map((r) => [r.label, r.link.href]);
    expect(rows(route(about))).toEqual([
      ['Español', '/es/sobre/'],
      ['العربية', '/ar/about/']
    ]);
    expect(rows(route(es))).toEqual([
      ['English', s.pages[about].route],
      ['العربية', '/ar/about/']
    ]);
    // Home has a Spanish version and no Arabic one: Arabic is left out from Home.
    expect(rows(route(home))).toEqual([['Español', '/es/']]);
    expect(rows(route(esHome))).toEqual([['English', '/']]);
    // A page with no translation links to each other language's Home, where it has one.
    expect(sw.homes.en.map((r) => r.link.href)).toEqual(['/es/']);
    expect(sw.homes.ar.map((r) => r.link.href)).toEqual(['/', '/es/']);
    expect(sw.homes.es.map((r) => r.link.href)).toEqual(['/']);
    expect(sw.routes[route(ar)].map((r) => r.id)).toEqual(['so-language-en', 'so-language-es']);
  });

  it('keeps switcher IDs apart from the menu links of its own', () => {
    const { s } = trilingual();
    expect(languageSwitch(s, new Set(), new Set(['so-language-es', 'so-language-es-2']))!.homes.en[0].id).toBe('so-language-es-3');
  });

  it('leaves out drafts, and is nothing for a site in one language', () => {
    const { s, es, about } = trilingual();
    const drafted = apply(s, { type: 'page.update', pageId: es, draft: true });
    const route = '/' + s.pages[about].route.replace(/^\/|\/$/g, '');
    // Its Spanish version a draft, About links to the Spanish Home instead.
    expect(languageSwitch(drafted, new Set())!.routes[route]?.map((r) => r.link.href)).toEqual(['/es/', '/ar/about/']);
    expect(languageSwitch(createStarterState('business', 'One', false), new Set())).toBeNull();
  });

  it('ends the header menu with the links, while it is on and the site has pages in more than one language', () => {
    const { s } = withSpanishHeader();
    expect(generateProject(s).get(LAYOUT)!).not.toContain('otherLanguages');
    const on = apply(s, { type: 'site.update', languageSwitcher: true });
    expect(on.site.languageSwitcher).toBe(true);
    for (const instrument of [false, true]) {
      const layout = generateProject(on, { instrument }).get(LAYOUT)!;
      // Both headers' menus, the Spanish one's and the default one's.
      expect(layout.match(/\.\.\.otherLanguages\]/g)).toHaveLength(2);
      expect(layout).toMatch(/const otherLanguages = \$derived\(/);
      expect(layout).toContain('"Español"');
      // The links say which language they lead to, and the header's link carries it to the anchor (#4161).
      expect(layout).toContain('"lang":"es"');
      const header = [...generateProject(on, { instrument }).values()]
        .filter((c): c is string => typeof c === 'string' && c.includes('so-header__link'))
        .join('\n');
      expect(header).toContain('lang={item.lang}');
      expect(header).toContain('hreflang={item.lang}');
      expect(header).toContain('dir={item.dir}');
      expect(() => compile(layout, { generate: 'server', filename: LAYOUT, runes: true })).not.toThrow();
      expect(() => compile(layout, { generate: 'client', filename: LAYOUT, runes: true })).not.toThrow();
    }
    expect(apply(on, { type: 'site.update', languageSwitcher: false }).site.languageSwitcher).toBeUndefined();
    const single = apply(createStarterState('business', 'One', false), { type: 'site.update', languageSwitcher: true });
    expect(generateProject(single).get(LAYOUT)!).not.toContain('otherLanguages');
  });

  it('says a connected header menu has nothing only while it has no language links either (#2870)', () => {
    const { s } = withSpanishHeader();
    let on = apply(s, { type: 'site.update', languageSwitcher: true }, {
      type: 'collection.create',
      collectionId: 'places',
      kind: 'structured',
      singularName: 'Place',
      route: '/places/',
      pages: { detail: true, archive: false },
      fields: {}
    } as Ops[number]);
    const menu = headerOf(on);
    on = apply(on, {
      type: 'instance.setListSource',
      owner: header,
      nodeId: menu.id,
      prop: 'links',
      source: { query: { collectionId: 'places' }, fields: { label: 'title', link: 'entryLink' }, empty: 'No places yet.' }
    });
    const layout = generateProject(on).get(LAYOUT)!;
    expect(layout).toMatch(
      /\{#if otherLanguages\.length === 0\}\s*<div class="so-container">\s*<p class="so-collection-empty">\{"No places yet\."\}/
    );
    expect(() => compile(layout, { generate: 'server', filename: LAYOUT, runes: true })).not.toThrow();
  });

  it('names a language in its own words, or by its code', () => {
    expect(nativeLanguageName('es')).toBe('Español');
    expect(nativeLanguageName('de')).toBe('Deutsch');
    expect(nativeLanguageName('ar')).toBe('العربية');
    expect(nativeLanguageName('qqq')).toBe('qqq');
    expect(nativeLanguageName('not a code')).toBe('not a code');
  });
});

describe('the assistant sees each version', () => {
  it("lists each top-level node's language and the switcher", () => {
    const { s, copy } = withSpanishHeader();
    type Summary = { site: { languageSwitcher?: boolean }; shell: { header: Array<{ id: string; language?: string }> } };
    const summary = projectSummary(apply(s, { type: 'site.update', languageSwitcher: true }), 1) as unknown as Summary;
    expect(summary.shell.header.map((n) => [n.id, n.language])).toEqual([
      [headerOf(s).id, undefined],
      [copy, 'es']
    ]);
    expect(summary.site.languageSwitcher).toBe(true);
    expect((projectSummary(s, 1) as unknown as Summary).site.languageSwitcher).toBeUndefined();
  });
});

describe('what the website takes of each version', () => {
  /** withSpanishHeader() with About's Spanish version a draft and the Spanish Home published. */
  function draftSpanishBut() {
    const t = withSpanishHeader();
    return { ...t, s: apply(t.s, { type: 'page.update', pageId: t.es, draft: true }) };
  }

  /** trilingual() with every Spanish page a draft, and a Spanish header of its own linking to one of them. */
  function draftSpanish() {
    const { s: base, copy, es, esHome } = withSpanishHeader();
    return {
      s: apply(base, { type: 'page.update', pageId: es, draft: true }, { type: 'page.update', pageId: esHome, draft: true }),
      copy,
      es
    };
  }

  it('leaves out a version only drafts show, and keeps one a published page shows', () => {
    const { s, copy } = draftSpanish();
    const live = publishedState(s);
    expect(live.site.shell.header.rootIds).toEqual([headerOf(s).id]);
    expect(Object.hasOwn(live.site.shell.header.nodes, copy)).toBe(false);
    // The project keeps it, to publish with its pages.
    expect(s.site.shell.header.rootIds).toContain(copy);
    const { s: shown, copy: kept } = withSpanishHeader();
    expect(publishedState(shown).site.shell.header.rootIds).toContain(kept);
    // A published page in the language that hides the header shows none of its versions...
    const { s: spanish, copy: unseen, es, esHome } = withSpanishHeader();
    const hidden = apply(
      spanish,
      { type: 'page.update', pageId: esHome, draft: true },
      { type: 'page.update', pageId: es, showHeader: false }
    );
    expect(publishedState(hidden).site.shell.header.rootIds).not.toContain(unseen);
    // ...but a translated Home's section has the not-found page, which shows its language's version.
    const { s: half, copy: kept2, esHome: home2 } = draftSpanishBut();
    const homeHides = apply(half, { type: 'page.update', pageId: home2, showHeader: false });
    expect(publishedState(homeHides).site.shell.header.rootIds).toContain(kept2);
    expect(publishedState(half).site.shell.header.rootIds).toContain(kept2);
    // The default Home has no section: in a language of its own with its header hidden, it keeps no version.
    const english = createStarterState('business', 'Test Studio', false);
    const homeSpanish = apply(english, { type: 'page.update', pageId: english.site.homePageId, language: 'es' });
    const localized = apply(
      homeSpanish,
      { type: 'shell.localize', part: 'header', language: 'es' },
      { type: 'page.update', pageId: homeSpanish.site.homePageId, showHeader: false }
    );
    expect(publishedState(localized).site.shell.header.rootIds).toEqual([headerOf(localized).id]);
    // A footer's own versions go the same way.
    const footed = apply(s, { type: 'shell.localize', part: 'footer', language: 'es' });
    expect(publishedState(footed).site.shell.footer.rootIds).toEqual([footed.site.shell.footer.rootIds[0]]);
  });

  it('never stops publication for a link no published page shows', () => {
    const { s } = draftSpanish();
    // The Spanish header links to the Spanish drafts, and no published page shows it.
    expect(publicationPlan(s).draftLinks.filter((l) => l.owner.kind === 'shell')).toEqual([]);
    const { s: shown, copy } = withSpanishHeader();
    const drafted = apply(shown, { type: 'page.update', pageId: byTitle(shown, 'Sobre nosotros').id, draft: true });
    // Spanish Home is published and shows the Spanish header's link to the draft.
    expect(publicationPlan(drafted).draftLinks.some((l) => l.owner.kind === 'shell' && l.nodeId === copy)).toBe(true);
  });

  it("counts a section of a language's own footer only on that language's pages", () => {
    const { s: base, es, about } = trilingual();
    const res = applyOperations(base, [{ type: 'shell.localize', part: 'footer', language: 'es' }]);
    const [copy] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    const s = apply(res.state, { type: 'node.setContent', owner: footer, nodeId: copy, field: 'anchor', value: 'contacto' } as never);
    expect(pageIds(s, es).has('contacto')).toBe(true);
    expect(pageIds(s, about).has('contacto')).toBe(false);
  });

  it('refuses to give a language back the shared version where an anchor would then show twice', () => {
    const { s: base } = trilingual();
    const s1 = apply(
      base,
      { type: 'shell.localize', part: 'header', language: 'es' },
      { type: 'shell.localize', part: 'footer', language: 'es' }
    );
    const spanishFooter = s1.site.shell.footer.rootIds[1];
    const s = apply(
      s1,
      { type: 'node.setContent', owner: header, nodeId: headerOf(s1).id, field: 'anchor', value: 'contact' } as never,
      { type: 'node.setContent', owner: footer, nodeId: spanishFooter, field: 'anchor', value: 'contact' } as never
    );
    expect(() => applyOperations(s, [{ type: 'shell.unlocalize', part: 'header', language: 'es' }])).toThrow(
      /anchor “contact” in both the header and the footer/
    );
    expect(() => applyOperations(s, [{ type: 'shell.unlocalize', part: 'footer', language: 'es' }])).not.toThrow();
    // Spanish pages that hide the header never show the two together.
    const hidden = Object.values(s.pages)
      .filter((p) => p.language === 'es')
      .reduce((st, p) => apply(st, { type: 'page.update', pageId: p.id, showHeader: false }), s);
    expect(() => applyOperations(hidden, [{ type: 'shell.unlocalize', part: 'header', language: 'es' }])).not.toThrow();
  });

  it('says which node each copy is of', () => {
    const { s } = trilingual();
    const res = applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
    const { nodeIds, copies } = res.results[0] as { nodeIds: string[]; copies: Record<string, string> };
    expect(copies).toEqual({ [headerOf(s).id]: nodeIds[0] });
  });

  it("lets a regional site language's pages and its primary language's each have their own", () => {
    const { s: base } = trilingual();
    const s = apply(
      base,
      { type: 'site.update', language: 'pt-BR' },
      { type: 'page.update', pageId: byTitle(base, 'Contact').id, language: 'pt' }
    );
    const res = applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'pt' }]);
    const [copy] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    expect(shellMenu(res.state, 'header', 'pt')!.node.id).toBe(copy);
    expect(shellMenu(res.state, 'header')!.node.id).toBe(headerOf(s).id);
  });

  it("puts a new page in a language into that language's menu", () => {
    const { s, copy } = withSpanishHeader();
    const res = applyOperations(s, [{ type: 'page.create', title: 'Oferta', route: '/es/oferta/', language: 'es', addToNavigation: true }]);
    expect(res.results[0]).toMatchObject({ addedToNavigation: true });
    // Inside the Spanish Home's address, it goes under that page's link.
    const rows = node(res.state.site.shell.header, copy).props.links as Array<{ label: string; sub?: boolean }>;
    expect(rows.map((r) => [r.label, !!r.sub])).toEqual([
      ['Inicio', false],
      ['Oferta', true],
      ['Sobre nosotros', false]
    ]);
    expect(labels(headerOf(res.state))).not.toContain('Oferta');
    expect(res.state.pages[(res.results[0] as { pageId: string }).pageId].language).toBe('es');
    expect(() => applyOperations(s, [{ type: 'page.create', title: 'X', language: 'not a code' }])).toThrow();
  });

  it("links a page without a version in a language to that language's Home, and the layout carries the same links", () => {
    const { s: base } = trilingual();
    const contact = byTitle(base, 'Contact').id;
    const dup = applyOperations(base, [{ type: 'page.duplicate', pageId: contact, title: 'اتصل' }]);
    const ar = (dup.results[0] as { pageId: string }).pageId;
    const s = apply(
      dup.state,
      { type: 'page.update', pageId: ar, route: '/ar/contact/', language: 'ar', linkTranslationTo: contact },
      { type: 'site.update', languageSwitcher: true }
    );
    const route = '/' + s.pages[contact].route.replace(/^\/|\/$/g, '');
    const sw = languageSwitch(s, new Set())!;
    // Contact has no Spanish version: Spanish leads to its Home.
    expect(sw.routes[route].map((r) => [r.label, r.link.href])).toEqual([
      ['Español', '/es/'],
      ['العربية', '/ar/contact/']
    ]);
    const layout = generateProject(s).get(LAYOUT)!;
    expect(JSON.parse(layout.match(/const switchRoutes = (\{.*\});/)![1])).toEqual(sw.routes);
    expect(JSON.parse(layout.match(/const switchHomes = (\{.*\});/)![1])).toEqual(sw.homes);
  });
});

describe("a language's own header or footer links to that language's pages (#4162)", () => {
  type Item = { label: string; link: { type: string; target: string } };
  const items = (n: InstanceNode) => (n.props.links as Item[]).map((l) => [l.label, l.link.target]);

  for (const part of ['header', 'footer'] as const) {
    it(`leads the ${part}'s links to each translation, and leaves the rest`, () => {
      const t = trilingual();
      const contact = byTitle(t.s, 'Contact').id;
      const original = t.s.site.shell[part].rootIds[0];
      // Contact has a version in Arabic and none in Spanish.
      const made = applyOperations(t.s, [{ type: 'page.duplicate', pageId: contact, title: 'اتصل' }]);
      const arabic = apply(made.state, {
        type: 'page.update',
        pageId: (made.results[0] as { pageId: string }).pageId,
        language: 'ar',
        linkTranslationTo: contact
      });
      const res = applyOperations(arabic, [{ type: 'shell.localize', part, language: 'es' }]);
      const [copy] = (res.results[0] as { nodeIds: string[] }).nodeIds;
      expect(items(node(res.state.site.shell[part], copy))).toEqual([
        ['Inicio', t.esHome],
        ['Sobre nosotros', t.es],
        ['Contact', contact]
      ]);
      // The one it was copied from keeps its own links.
      expect(node(res.state.site.shell[part], original)).toEqual(node(t.s.site.shell[part], original));
      expect(validateState(res.state).filter((d) => d.severity === 'error')).toEqual([]);
    });
  }
});

describe("what a language's copy leads on, and what it leaves (#4162)", () => {
  const link = (target: string, anchor?: string) => ({ type: 'page' as const, target, ...(anchor ? { anchor } : {}) });
  const setProp = (prop: string, value: unknown, nodeId: string) =>
    ({ type: 'instance.setProp', owner: header, nodeId, prop, value }) as const;
  /** The Spanish copy of the header after `ops` on the header it is copied from. */
  const copied = (s: ProjectState, language = 'es', ...ops: Ops) => {
    const res = applyOperations(ops.length ? apply(s, ...ops) : s, [{ type: 'shell.localize', part: 'header', language }]);
    const [id] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    return { copy: node(res.state.site.shell.header, id) };
  };

  it('keeps a label of the author’s own, a link of another kind, and renames the action named by the title', () => {
    const { s, about, es, esHome, home } = trilingual();
    const id = headerOf(s).id;
    const out = copied(
      s,
      'es',
      setProp(
        'links',
        [
          { label: 'Start here', link: link(home) },
          { label: 'About', link: { type: 'url', target: 'https://example.com/' } }
        ],
        id
      ),
      setProp('ctaLink', { ...link(about), newTab: true }, id),
      setProp('ctaLabel', ' About ', id)
    ).copy;
    expect((out.props.links as Array<{ label: string; link: unknown }>).map((l) => [l.label, l.link])).toEqual([
      ['Start here', link(esHome)],
      ['About', { type: 'url', target: 'https://example.com/' }]
    ]);
    expect(out.props.ctaLink).toEqual({ ...link(es), newTab: true });
    expect(out.props.ctaLabel).toBe('Sobre nosotros');
  });

  it('leaves a link to a published page alone while its version is a draft', () => {
    const { s, es, about, esHome } = trilingual();
    const out = copied(apply(s, { type: 'page.update', pageId: es, draft: true })).copy;
    expect((out.props.links as Array<{ link: { target: string } }>).map((l) => l.link.target).slice(0, 2)).toEqual([esHome, about]);
    expect(labels(out)[1]).toBe('About');
    // A link that already goes to a draft goes to the draft version.
    const both = apply(s, { type: 'page.update', pageId: es, draft: true }, { type: 'page.update', pageId: about, draft: true });
    expect((copied(both).copy.props.links as Array<{ link: { target: string } }>)[1].link.target).toBe(es);
  });

  it('keeps a section the version has and drops one it does not', () => {
    const { s, about, es } = trilingual();
    const section = s.pages[es].rootIds[0];
    const withAnchors = apply(
      s,
      { type: 'node.setContent', owner: { kind: 'page', id: about }, nodeId: s.pages[about].rootIds[0], field: 'anchor', value: 'team' },
      { type: 'node.setContent', owner: { kind: 'page', id: es }, nodeId: section, field: 'anchor', value: 'team' },
      {
        type: 'node.setContent',
        owner: { kind: 'page', id: about },
        nodeId: s.pages[about].rootIds[1],
        field: 'anchor',
        value: 'elsewhere'
      }
    );
    const out = copied(
      withAnchors,
      'es',
      setProp(
        'links',
        [
          { label: 'Team', link: link(about, 'team') },
          { label: 'Gone', link: link(about, 'elsewhere') }
        ],
        headerOf(s).id
      )
    ).copy;
    expect((out.props.links as Array<{ link: unknown }>).map((l) => l.link)).toEqual([link(es, 'team'), link(es)]);
  });

  it("takes the one regional version for a language without a region, and a region's own over it", () => {
    const { s, es } = trilingual();
    const regional = apply(s, { type: 'page.update', pageId: es, language: 'es-ES' });
    expect((copied(regional, 'es').copy.props.links as Array<{ link: { target: string } }>)[1].link.target).toBe(es);
    // A Mexican copy of the Spanish header: its links move to the Mexican versions, and the rest stay Spanish.
    const { s: spanish, es: aboutEs, esHome } = withSpanishHeader();
    const made = applyOperations(spanish, [{ type: 'page.duplicate', pageId: aboutEs, title: 'Nosotros' }]);
    const mx = (made.results[0] as { pageId: string }).pageId;
    const linked = apply(made.state, { type: 'page.update', pageId: mx, language: 'es-MX', linkTranslationTo: aboutEs });
    expect(
      (copied(linked, 'es-mx').copy.props.links as Array<{ label: string; link: { target: string } }>).map((l) => [l.label, l.link.target])
    ).toEqual([
      ['Inicio', esHome],
      ['Nosotros', mx]
    ]);
  });

  it('gives the copy its own list where the design’s default menu links a page, with its item styles', () => {
    const { s, about, es } = trilingual();
    const base = structuredClone(s);
    const placed = headerOf(base);
    const def = base.components[placed.definitionId];
    const list = def.properties.links as unknown as { default: unknown[] };
    list.default = [{ id: 'item-1', label: 'About', link: link(about), sub: false }];
    delete placed.props.links;
    placed.itemOverrides = { any: { list: 'links', items: { 'item-1': { base: { color: 'red' } } } } } as never;
    const res = applyOperations(base, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
    const [id] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    const out = node(res.state.site.shell.header, id);
    const [item] = out.props.links as Array<{ id: string; label: string; link: unknown }>;
    expect([item.label, item.link]).toEqual(['Sobre nosotros', link(es)]);
    expect(item.id).not.toBe('item-1');
    expect(Object.keys(out.itemOverrides!.any.items)).toEqual([item.id]);
    // The design and the header it was copied from keep theirs.
    expect((res.state.components[placed.definitionId].properties.links as unknown as { default: unknown[] }).default).toEqual(list.default);
    expect(node(res.state.site.shell.header, placed.id).props.links).toBeUndefined();
  });

  it('leads on a button, a link in text and a linked box', () => {
    const { s, about, es } = trilingual();
    const base = structuredClone(s);
    const tree = base.site.shell.header;
    tree.nodes.box = { id: 'box', kind: 'element', tag: 'div', children: ['button', 'prose', 'card'] };
    tree.nodes.button = { id: 'button', kind: 'link', link: link(about), label: 'About', ariaLabel: 'About', appearance: 'primary' };
    tree.nodes.prose = {
      id: 'prose',
      kind: 'text',
      tag: 'div',
      rich: true,
      text: [
        {
          type: 'p',
          spans: [
            { text: 'Read ' },
            { text: 'Ab', link: link(about) },
            { text: 'out ', strong: true, link: link(about) },
            { text: 'or ' },
            { text: 'our story', link: link(about) }
          ]
        }
      ]
    };
    tree.nodes.card = { id: 'card', kind: 'element', tag: 'div', link: link(about), children: ['title'] };
    tree.nodes.title = { id: 'title', kind: 'text', tag: 'p', text: 'About' };
    tree.rootIds.push('box');
    const res = applyOperations(base, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
    const { copies } = res.results[0] as { copies: Record<string, string> };
    const at = (id: string) => res.state.site.shell.header.nodes[copies[id]];
    expect(at('button')).toMatchObject({ link: link(es), label: 'Sobre nosotros', ariaLabel: 'Sobre nosotros' });
    expect(at('card')).toMatchObject({ link: link(es) });
    expect(at('title')).toMatchObject({ text: 'Sobre nosotros' });
    expect((at('prose') as { text: unknown }).text).toEqual([
      {
        type: 'p',
        spans: [{ text: 'Read ' }, { text: 'Sobre nosotros ', link: link(es) }, { text: 'or ' }, { text: 'our story', link: link(es) }]
      }
    ]);
    expect(res.state.site.shell.header.nodes.button).toEqual(base.site.shell.header.nodes.button);
  });

  it('takes no regional version that has a header of its own, nor one of two', () => {
    const { s, es, about } = trilingual();
    const spain = apply(s, { type: 'page.update', pageId: es, language: 'es-ES' });
    const target = (state: ProjectState) => (copied(state, 'es').copy.props.links as Array<{ link: { target: string } }>)[1].link.target;
    expect(target(apply(spain, { type: 'shell.localize', part: 'header', language: 'es-es' }))).toBe(about);
    const made = applyOperations(spain, [{ type: 'page.duplicate', pageId: es, title: 'Nosotros' }]);
    const mx = (made.results[0] as { pageId: string }).pageId;
    const two = apply(made.state, { type: 'page.update', pageId: mx, language: 'es-MX', linkTranslationTo: about });
    expect(target(two)).toBe(about);
    // With a header of its own for Mexico, Spain's pages are the only others the Spanish copy shows on.
    const own = apply(two, { type: 'shell.localize', part: 'header', language: 'es-mx' });
    expect(target(own)).toBe(es);
    // A link to Spain's page, which shows the copy, is not moved to another region's.
    const third = applyOperations(own, [{ type: 'page.duplicate', pageId: es, title: 'Quiénes somos' }]);
    const ar = (third.results[0] as { pageId: string }).pageId;
    const argentina = apply(
      third.state,
      { type: 'page.update', pageId: ar, language: 'es-AR', linkTranslationTo: about },
      {
        type: 'instance.setProp',
        owner: header,
        nodeId: headerOf(third.state).id,
        prop: 'links',
        value: [
          { label: 'Home', link: link(third.state.site.homePageId) },
          { label: 'About', link: link(es) }
        ]
      }
    );
    expect(target(argentina)).toBe(es);
  });

  it('keeps the words where the version’s title is longer than the field allows', () => {
    const { s, about, es } = trilingual();
    const long = apply(s, { type: 'page.update', pageId: es, title: 'Sobre nuestro equipo de atención al cliente' });
    const id = headerOf(s).id;
    expect(s.components[headerOf(s).definitionId].properties.noticeLabel).toMatchObject({ maxLength: 40 });
    const out = copied(
      long,
      'es',
      setProp('notice', 'Read this', id),
      setProp('noticeLink', link(about), id),
      setProp('noticeLabel', 'About', id)
    ).copy;
    expect([out.props.noticeLink, out.props.noticeLabel]).toEqual([link(es), 'About']);
  });

  it('renames the field the design shows on a link, whatever it is called', () => {
    const { s, about, es } = trilingual();
    const base = structuredClone(s);
    base.components.menu = {
      ...base.components[headerOf(base).definitionId],
      id: 'menu',
      kind: 'managed',
      source: undefined,
      properties: {
        rows: {
          type: 'list',
          label: 'Rows',
          itemLabel: 'Row',
          default: [],
          fields: {
            label: { type: 'string', label: 'Label', default: '' },
            copy: { type: 'string', label: 'Copy', default: '' },
            destinationLabel: { type: 'string', label: 'Accessible name', default: '' },
            shared: { type: 'string', label: 'Shared', default: '' },
            other: { type: 'link', label: 'Other', default: { type: 'none', target: '' } },
            elsewhere: { type: 'link', label: 'Elsewhere', default: { type: 'none', target: '' } },
            destination: { type: 'link', label: 'Destination', default: { type: 'none', target: '' } }
          }
        }
      },
      tree: {
        rootIds: ['r'],
        nodes: {
          r: { id: 'r', kind: 'repeat', list: { $prop: 'rows' }, children: ['b', 'c', 'd', 'e'] },
          b: { id: 'b', kind: 'link', link: { $item: 'destination' }, label: { $item: 'copy' }, appearance: 'primary' },
          // Two more buttons show one field, going to two places.
          c: { id: 'c', kind: 'link', link: { $item: 'other' }, label: { $item: 'shared' }, appearance: 'primary' },
          d: { id: 'd', kind: 'link', link: { $item: 'elsewhere' }, label: { $item: 'shared' }, appearance: 'primary' },
          e: { id: 'e', kind: 'link', link: { $item: 'elsewhere' }, label: { $item: 'label' }, appearance: 'primary' }
        }
      }
    } as never;
    base.site.shell.header.nodes.menu = {
      id: 'menu',
      kind: 'instance',
      definitionId: 'menu',
      props: {
        rows: [
          {
            id: 'i_row',
            label: 'About',
            copy: 'About',
            destinationLabel: 'About',
            shared: 'About',
            destination: link(about),
            other: link(about),
            elsewhere: { type: 'url', target: 'https://example.com/' }
          }
        ]
      }
    };
    base.site.shell.header.rootIds.push('menu');
    const res = applyOperations(base, [{ type: 'shell.localize', part: 'header', language: 'es' }]);
    const { copies } = res.results[0] as { copies: Record<string, string> };
    expect((node(res.state.site.shell.header, copies.menu).props.rows as unknown[])[0]).toMatchObject({
      label: 'About',
      copy: 'Sobre nosotros',
      destinationLabel: 'Sobre nosotros',
      shared: 'About',
      destination: link(es),
      other: link(es)
    });
  });
});
