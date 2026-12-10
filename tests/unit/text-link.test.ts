/**
 * Plain text whose words lead somewhere as a whole (#5040): a collection layout's entry title as a real heading, its
 * link inside the heading (`<h2><a>…</a></h2>`) at the level the author picks, as the ready-made cards render it.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createRawSnippet, type Component } from 'svelte';
import type { ComponentDefinition, ElementNode, InstanceNode, NodeTree, OwnerRef, ProjectState, TextNode } from '@shared/types';
import { SCHEMA_VERSION, isBinding } from '@shared/types';
import { pageMarkdown } from '@generator/markdown';
import { contentModeChecker } from '@pipeline/content-mode';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { linkSvelte } from '@generator/runtime-files';
import { siteLinks } from '@generator/checks';
import { publishedState } from '@engine/published-state';

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Three published posts, newest first: Charlie, Bravo, Alpha. */
function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    ...['Alpha', 'Bravo', 'Charlie'].map(
      (title, i) =>
        ({
          type: 'entry.create',
          collectionId: 'posts',
          entryId: `en_${title.toLowerCase()}`,
          title,
          publishedAt: `2026-0${i + 1}-01`,
          draft: false,
          body: [`${title} body.`],
          excerpt: `${title} in short.`
        }) as EditOperation
    )
  );
}

const ARCHIVE: OwnerRef = { kind: 'archive', id: 'posts' } as OwnerRef;
const started = (s: ProjectState) =>
  run(s, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
const layout = (s: ProjectState): NodeTree => s.collections.posts.settings.archiveTemplate!;
const title = (s: ProjectState) => Object.values(layout(s).nodes).find((n) => n.name === 'Title') as TextNode;
const errors = (s: ProjectState) => validateState(s).filter((i) => i.severity === 'error');

/** The site's pages rendered on the server, as visitors are first sent them (comments left out). */
async function renderSite(s: ProjectState): Promise<(file: string) => Promise<string>> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'text-link-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(
    navigation,
    'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {}; export const goto = () => {}; export const replaceState = () => {}; export const snapshot = () => {};\n'
  );
  const state = join(dir, 'app-state.js');
  writeFileSync(
    state,
    'export const page = { url: new URL("https://example.com/"), status: 200, error: null, params: {}, data: {}, route: { id: "/" } };\n'
  );
  for (const [path, source] of generateProject(publishedState(s))) {
    if (!path.startsWith('src/') || !/\.(svelte|js|ts)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte')
      ? compile(source, { filename: path, generate: 'server', runes: true }).js.code
      : path.endsWith('.svelte.js')
        ? compileModule(source, { filename: path, generate: 'server' }).js.code
        : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/^\s*import\s+(["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/(["'])\$app\/state\1/g, JSON.stringify(state))
    );
  }
  return async (file) => {
    const Page = (await import(/* @vite-ignore */ join(dir, `${file}.js`))).default as Component<Record<string, unknown>>;
    return render(Page, { props: { children: () => {}, data: {} } }).body.replace(/<!--[\s\S]*?-->/g, '');
  };
}

/** Each heading of `level` with its words inside one link: [href, words]. */
const linkedHeadings = (html: string, level: number) =>
  [...html.matchAll(new RegExp(`<h${level}\\b[^>]*><a href="([^"]*)"[^>]*>([^<]*)</a></h${level}>`, 'g'))].map((m) => [m[1], m[2]]);

describe('a collection layout’s entry title as a linked heading (#5040)', () => {
  it('starts an index layout’s titles as headings, each linked inside to its entry’s page', async () => {
    const s = started(blog());
    expect(errors(s)).toEqual([]);
    expect(title(s)).toMatchObject({ kind: 'text', tag: 'h2', text: { $item: 'title' }, link: { $item: 'entryLink' } });
    const html = await (await renderSite(s))('src/routes/blog/+page.svelte');
    expect(linkedHeadings(html, 2)).toEqual([
      ['/blog/charlie/', 'Charlie'],
      ['/blog/bravo/', 'Bravo'],
      ['/blog/alpha/', 'Alpha']
    ]);
    // A bare anchor, as the ready-made card's title is: the theme's heading link styles reach it.
    expect(html).not.toMatch(/<h2\b[^>]*><a [^>]*class=/);
  });

  it('renders the level the author picks, its words still linked', async () => {
    const s = started(blog());
    const id = title(s).id;
    const h3 = run(s, { type: 'node.setContent', owner: ARCHIVE, nodeId: id, field: 'tag', value: 'h3' } as EditOperation);
    expect(errors(h3)).toEqual([]);
    const html = await (await renderSite(h3))('src/routes/blog/+page.svelte');
    expect(linkedHeadings(html, 2)).toEqual([]);
    expect(linkedHeadings(html, 3).map(([, words]) => words)).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('binds the destination to each row’s entry, and clears it back to plain words', () => {
    const s = started(blog());
    const id = title(s).id;
    const cleared = applyOperations(s, [
      { type: 'node.setBinding', owner: ARCHIVE, nodeId: id, field: 'link', binding: null } as EditOperation
    ]).state;
    expect(title(cleared)).not.toHaveProperty('link');
    expect(errors(cleared)).toEqual([]);
    const bound = run(cleared, {
      type: 'node.setBinding',
      owner: ARCHIVE,
      nodeId: id,
      field: 'link',
      binding: { $item: 'entryLink' }
    } as EditOperation);
    expect(title(bound).link).toEqual({ $item: 'entryLink' });
    // A row's link field is a link; its words are not.
    expect(() =>
      run(cleared, { type: 'node.setBinding', owner: ARCHIVE, nodeId: id, field: 'link', binding: { $item: 'title' } } as EditOperation)
    ).toThrow();
  });
});

describe('a page’s linked heading', () => {
  const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
  const heading = (s: ProjectState, link?: unknown, more: EditOperation[] = []) => {
    let next = run(s, {
      type: 'node.insert',
      owner: home(s),
      parentId: null,
      index: 0,
      primitive: 'heading',
      newNodeId: 'n_title'
    } as EditOperation);
    if (link !== undefined)
      next = run(next, { type: 'node.setContent', owner: home(next), nodeId: 'n_title', field: 'link', value: link } as EditOperation);
    return more.length ? run(next, ...more) : next;
  };
  const node = (s: ProjectState) => s.pages[s.site.homePageId].nodes.n_title as TextNode;

  it('sets a destination of the author’s, and goes back to plain words with none', async () => {
    const s = createStarterState('blank', 'Plain', false);
    const about = Object.values(s.pages).find((p) => p.id !== s.site.homePageId);
    const target = about ? { type: 'page', target: about.id } : { type: 'url', target: 'https://example.com/about' };
    const linked = heading(s, target);
    expect(node(linked).link).toEqual(target);
    expect(errors(linked)).toEqual([]);
    const html = await (await renderSite(linked))('src/routes/+page.svelte');
    expect(html).toMatch(new RegExp(`<h2\\b[^>]*><a href="${about ? '/[^"]*' : 'https://example\\.com/about'}"[^>]*>`));
    const plain = run(linked, {
      type: 'node.setContent',
      owner: home(linked),
      nodeId: 'n_title',
      field: 'link',
      value: { type: 'none', target: '' }
    } as EditOperation);
    expect(node(plain)).not.toHaveProperty('link');
  });

  it('is among the site’s links, named by its words', () => {
    const s = heading(createStarterState('blank', 'Plain', false), { type: 'url', target: 'https://example.com/work' });
    const words = node(s).text;
    const link = siteLinks(publishedState(s)).find((l) => l.nodeId === 'n_title');
    expect(link).toMatchObject({ link: { type: 'url', target: 'https://example.com/work' }, label: words });
  });

  it('leads Markdown readers there too, as a linked heading', () => {
    const s = heading(createStarterState('blank', 'Plain', false), { type: 'url', target: 'https://example.com/work' });
    const words = String(node(s).text);
    const md = pageMarkdown(
      { state: s, route: '/', listedPage: () => true, listedEntry: () => true, href: (p) => p },
      s.pages[s.site.homePageId]
    );
    expect(md).toContain(`## [${words}](https://example.com/work)`);
  });

  it('leaves empty words unlinked, so no link goes without a name', async () => {
    const s = heading(createStarterState('blank', 'Plain', false), { type: 'url', target: 'https://example.com/work' });
    const empty = run(s, { type: 'node.setContent', owner: home(s), nodeId: 'n_title', field: 'text', value: '' } as EditOperation);
    expect(node(empty).link).toEqual({ type: 'url', target: 'https://example.com/work' });
    const html = await (await renderSite(empty))('src/routes/+page.svelte');
    expect(html).not.toContain('https://example.com/work');
    // Nor is it among the site's links, which a link to a draft would hold up an export for.
    expect(siteLinks(publishedState(empty)).some((l) => l.nodeId === 'n_title')).toBe(false);
  });

  it('can be retargeted in content mode, never given or relieved of its link', () => {
    const plain = heading(createStarterState('blank', 'Plain', false));
    const linked = run(plain, {
      type: 'node.setContent',
      owner: home(plain),
      nodeId: 'n_title',
      field: 'link',
      value: { type: 'url', target: 'https://example.com/work' }
    } as EditOperation);
    const set = (value: unknown) =>
      ({ type: 'node.setContent', owner: home(plain), nodeId: 'n_title', field: 'link', value }) as EditOperation;
    for (const state of [plain, linked]) state.manifest.editingMode = 'content';
    const to = { type: 'url', target: 'https://example.com/elsewhere' };
    expect(contentModeChecker(linked)(set(to))).toBeNull();
    expect(contentModeChecker(linked)(set({ type: 'none', target: '' }))).toBeTruthy();
    expect(contentModeChecker(plain)(set(to))).toBeTruthy();
  });

  it('makes its destination each placement’s own when it becomes a component', () => {
    const s = heading(createStarterState('blank', 'Plain', false), { type: 'url', target: 'https://example.com/work' });
    const made = run(s, { type: 'component.createFromNode', owner: home(s), nodeId: 'n_title', name: 'Linked title' } as EditOperation);
    const def = Object.values(made.components).find((d) => d.name === 'Linked title')!;
    const root = def.tree!.nodes[def.tree!.rootIds[0]] as TextNode;
    expect(isBinding(root.link)).toBe(true);
    const prop = (root.link as { $prop: string }).$prop;
    expect(def.properties[prop]).toMatchObject({ type: 'link', default: { type: 'url', target: 'https://example.com/work' } });
    expect(errors(made)).toEqual([]);
  });

  it('refuses one destination for rich text, which links its words span by span', () => {
    const s = createStarterState('blank', 'Plain', false);
    const rich = run(s, {
      type: 'node.insert',
      owner: home(s),
      parentId: null,
      index: 0,
      primitive: 'richtext',
      newNodeId: 'n_rich'
    } as EditOperation);
    expect(() =>
      run(rich, {
        type: 'node.setContent',
        owner: home(rich),
        nodeId: 'n_rich',
        field: 'link',
        value: { type: 'url', target: 'https://example.com' }
      } as EditOperation)
    ).toThrow(/span by span/);
    // Written by hand, it is reported.
    const hand = structuredClone(rich);
    (hand.pages[hand.site.homePageId].nodes.n_rich as TextNode).link = { type: 'url', target: 'https://example.com' };
    expect(errors(hand).map((i) => i.code)).toContain('TEXT_LINK_INVALID');
  });

  it('is a link of its own inside a card, which may hold none', () => {
    const s = createStarterState('blank', 'Plain', false);
    const card = run(
      s,
      { type: 'node.insert', owner: home(s), parentId: null, index: 0, primitive: 'container', newNodeId: 'n_card' } as EditOperation,
      { type: 'node.insert', owner: home(s), parentId: 'n_card', primitive: 'heading', newNodeId: 'n_title' } as EditOperation
    );
    const hand = structuredClone(card);
    const nodes = hand.pages[hand.site.homePageId].nodes;
    (nodes.n_card as ElementNode).link = { type: 'url', target: 'https://example.com/card' };
    expect(errors(hand).map((i) => i.code)).not.toContain('CARD_LINK_INTERACTIVE');
    (nodes.n_title as TextNode).link = { type: 'url', target: 'https://example.com/title' };
    expect(errors(hand).map((i) => i.code)).toContain('CARD_LINK_INTERACTIVE');
  });
});

describe('the Link helper’s inline form', () => {
  const build = async () => {
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'text-link-helper-'));
    roots.push(dir);
    writeFileSync(join(dir, 'paths.js'), 'export const resolve = (p) => "/studio" + p;\n');
    writeFileSync(
      join(dir, 'Link.js'),
      compile(linkSvelte(), { filename: 'Link.svelte', generate: 'server', runes: true }).js.code.replace(
        /(["'])\$app\/paths\1/g,
        "'./paths.js'"
      )
    );
    return (await import(/* @vite-ignore */ join(dir, 'Link.js'))).default as Component<Record<string, unknown>>;
  };
  const words = createRawSnippet(() => ({ render: () => '<time datetime="2026-01-01">New year</time>' }));
  const html = (Link: Component<Record<string, unknown>>, props: Record<string, unknown>) =>
    render(Link, { props: { inline: true, children: words, ...props } }).body.replace(/<!--[\s\S]*?-->/g, '');

  it('is a bare anchor round the words, with the site’s base path, new tab and counted clicks', async () => {
    const Link = await build();
    expect(html(Link, { link: { href: '/about/', newTab: true, event: '' } })).toBe(
      '<a href="/studio/about/" target="_blank" rel="noopener noreferrer" data-siteorigin-event=""><time datetime="2026-01-01">New year</time></a>'
    );
  });

  it('is the words alone when the link goes nowhere', async () => {
    const Link = await build();
    expect(html(Link, { link: null })).toBe('<time datetime="2026-01-01">New year</time>');
    expect(html(Link, { link: { href: 'javascript:alert(1)' } })).toBe('<time datetime="2026-01-01">New year</time>');
  });
});

describe('a design’s linked heading, detached onto a page', () => {
  const DEF = 'proj.linked-heading-ab12c';
  /** A design whose heading links to its placement's destination; Home places it twice, linked and not. */
  function project(): ProjectState {
    const s = createStarterState('blank', 'Detach', false);
    s.components[DEF] = {
      schemaVersion: SCHEMA_VERSION,
      id: DEF,
      componentId: 'project.linked-heading',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Linked heading',
      description: 'Test component.',
      category: 'custom',
      tags: ['custom'],
      icon: 'component',
      properties: {
        heading: { type: 'string', label: 'Heading', default: 'Default heading' },
        to: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
      },
      variantAxes: {},
      parts: {},
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'section', children: ['heading'] },
          heading: { id: 'heading', kind: 'text', tag: 'h2', text: { $prop: 'heading' }, link: { $prop: 'to' } }
        }
      },
      provenance: { createdBy: 'user' },
      license: 'Project'
    } as unknown as ComponentDefinition;
    const page = s.pages[s.site.homePageId];
    page.rootIds = ['n_linked', 'n_plain'];
    page.nodes = {
      n_linked: {
        id: 'n_linked',
        kind: 'instance',
        definitionId: DEF,
        props: { heading: 'Our work', to: { type: 'url', target: 'https://example.com/work' } }
      } as InstanceNode,
      n_plain: { id: 'n_plain', kind: 'instance', definitionId: DEF, props: { heading: 'Plain words' } } as InstanceNode
    };
    return s;
  }
  const detached = (s: ProjectState, nodeId: string) =>
    run(s, { type: 'component.detachInstance', owner: { kind: 'page', id: s.site.homePageId }, nodeId } as EditOperation);
  const headingOf = (s: ProjectState, words: string) =>
    Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'text' && n.text === words) as TextNode;

  it('keeps where its words lead, and drops a destination that goes nowhere', () => {
    const s = project();
    expect(errors(s)).toEqual([]);
    const linked = detached(s, 'n_linked');
    expect(headingOf(linked, 'Our work')).toMatchObject({ tag: 'h2', link: { type: 'url', target: 'https://example.com/work' } });
    const plain = detached(s, 'n_plain');
    expect(headingOf(plain, 'Plain words')).not.toHaveProperty('link');
    expect(errors(detached(linked, 'n_plain'))).toEqual([]);
  });
});
