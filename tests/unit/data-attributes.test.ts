/**
 * Custom data-* attributes on native elements (#5390): names checked (lower case, the site's own reserved), values kept
 * as literal text, edited through node.setContent with its lock checks, reported when a document holds a bad map, and
 * written in name order onto the element in the preview and the clean export, escaped so any text survives.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import type { ElementNode, GraphNode, IconNode, ImageNode, LinkNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import {
  DATA_ATTRIBUTE_MAX,
  dataAttributesProblem,
  dataNameProblem,
  renderedDataAttributes,
  reservedDataName
} from '@shared/data-attributes';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { EngineError } from '@engine/tree';
import { generateProject, pageFile } from '@generator/index';
import { resolveRefs } from '@engine/theme-content';
import { compactNode } from '@agent/context';
import { runSelectionTool, selectionTools } from '@agent/selection';
import { definitionTools, runDefinitionTool } from '@agent/definition';
import type { ToolHost } from '@agent/tools';

const fresh = () => createStarterState('business', 'Test Studio', false);
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });

/** An operation as the editor and the AI send it: through its schema first. */
function parse(o: unknown): EditOperation {
  const v = validateOperation(o);
  if (!v.ok) throw new Error(v.message);
  return v.op;
}
function apply(s: ProjectState, ops: unknown[]): ProjectState {
  return applyOperations(s, ops.map(parse)).state;
}
const rejects = (fn: () => unknown, msg: RegExp) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    expect((e as Error).message).toMatch(msg);
    return;
  }
  throw new Error('expected the operation to be rejected');
};
const set = (s: ProjectState, nodeId: string, value: unknown) => ({
  type: 'node.setContent',
  owner: owner(s),
  nodeId,
  field: 'dataAttributes',
  value
});

/** Home with a card holding a heading, a picture, a button and an icon, then a divider and a section placement. */
function page(): ProjectState {
  const s = fresh();
  const p = home(s);
  const add = (n: GraphNode) => (p.nodes[n.id] = n);
  add({ id: 'n_card', kind: 'element', tag: 'div', children: ['n_title', 'n_photo', 'n_button', 'n_icon'] } as ElementNode);
  add({ id: 'n_title', kind: 'text', tag: 'h3', text: 'Card' } as TextNode);
  add({ id: 'n_photo', kind: 'image', image: { assetId: null, alt: '' } } as ImageNode);
  add({
    id: 'n_button',
    kind: 'link',
    link: { type: 'url', target: 'https://example.com' },
    label: 'Go',
    appearance: 'primary'
  } as LinkNode);
  add({ id: 'n_icon', kind: 'icon', icon: 'arrow-right' } as IconNode);
  add({ id: 'n_rule', kind: 'divider' } as GraphNode);
  p.rootIds.push('n_card', 'n_rule');
  return s;
}
const node = (s: ProjectState, id: string) => home(s).nodes[id];

describe('a data attribute’s name', () => {
  it('takes lower-case data- names with letters, digits, -, _ and dots', () => {
    for (const name of ['data-track', 'data-x', 'data-test-id', 'data-lottie_src', 'data-v1.2', 'data-a-b-c'])
      expect(dataNameProblem(name)).toBeNull();
  });

  it('refuses capitals, other characters and names that are not data- names', () => {
    expect(dataNameProblem('data-Track')).toMatch(/lower case: data-track/);
    expect(dataNameProblem('DATA-TRACK')).toMatch(/lower case/);
    for (const name of [
      'track',
      'data-',
      'data-1x',
      'data--x',
      'data-a b',
      'data-a"b',
      'data-a=b',
      'data-a>',
      'aria-label',
      'onclick',
      'data-é'
    ])
      expect(dataNameProblem(name), name).toMatch(/isn’t a data attribute’s name/);
    expect(dataNameProblem('')).toMatch(/needs a name/);
    expect(dataNameProblem(`data-${'a'.repeat(59)}`)).toBeNull();
    expect(dataNameProblem(`data-${'a'.repeat(60)}`)).toMatch(/at most 64/);
  });

  it('reserves the names the editor and the generated site use themselves', () => {
    for (const name of [
      'data-so-node',
      'data-so-ctx',
      'data-so-anything',
      'data-siteorigin-event',
      'data-appear',
      'data-appear-delay',
      'data-appear-state',
      'data-sveltekit-preload-data',
      'data-sveltekit-reload',
      'data-search-ignore',
      'data-viewer-group'
    ]) {
      expect(reservedDataName(name), name).toBe(true);
      expect(dataNameProblem(name), name).toMatch(/used by the site itself/);
    }
    // Close to a reserved one is still the author's.
    for (const name of ['data-soup', 'data-appearance', 'data-sveltekitten', 'data-search']) expect(dataNameProblem(name), name).toBeNull();
  });

  it('checks a whole map: text values only, at most 32 of them', () => {
    expect(dataAttributesProblem({ 'data-a': '', 'data-b': 'x' })).toBeNull();
    expect(dataAttributesProblem({ 'data-a': 1 })).toMatch(/value of data-a is text/);
    expect(dataAttributesProblem({ 'data-a': true })).toMatch(/is text/);
    expect(dataAttributesProblem(['data-a'])).toMatch(/object of names and values/);
    expect(dataAttributesProblem({ 'data-a': 'x'.repeat(2000) })).toBeNull();
    expect(dataAttributesProblem({ 'data-a': 'x'.repeat(2001) })).toMatch(/at most 2000/);
    // One line: a server render folds CR into LF, and an HTML parser reads NUL as a replacement character.
    for (const v of ['a\nb', 'a\rb', 'a\0b', 'a\u0001b', 'a\u0008b', 'a\u001fb', 'a\u007fb', 'a\uD800b', 'a\uDC00'])
      expect(dataAttributesProblem({ 'data-a': v }), JSON.stringify(v)).toMatch(/one line of plain text/);
    expect(dataAttributesProblem({ 'data-a': 'tab\there \u2028 \uD83D\uDE00' })).toBeNull();
    const many = Object.fromEntries(Array.from({ length: DATA_ATTRIBUTE_MAX + 1 }, (_, i) => [`data-a${i}`, '']));
    expect(dataAttributesProblem(many)).toMatch(/at most 32/);
    delete many[`data-a${DATA_ATTRIBUTE_MAX}`];
    expect(dataAttributesProblem(many)).toBeNull();
    // At most 4000 characters of values in all, so one element's stay a small part of what the AI reads of it.
    expect(dataAttributesProblem({ 'data-a': 'x'.repeat(2000), 'data-b': 'x'.repeat(2000) })).toBeNull();
    expect(dataAttributesProblem({ 'data-a': 'x'.repeat(2000), 'data-b': 'x'.repeat(2000), 'data-c': 'x' })).toMatch(
      /4000 characters in all/
    );
  });

  it('renders valid entries in name order whatever order they were added in', () => {
    expect(renderedDataAttributes({ 'data-z': '1', 'data-a': '2', 'data-so-node': 'x', 'data-m': 3 })).toEqual([
      ['data-a', '2'],
      ['data-z', '1']
    ]);
  });
});

describe('editing an element’s data attributes', () => {
  it('sets, replaces and clears the whole map, each as one edit', () => {
    const s0 = page();
    let s = apply(s0, [set(s0, 'n_card', { 'data-track': 'hero', 'data-ready': '' })]);
    expect(node(s, 'n_card').dataAttributes).toEqual({ 'data-track': 'hero', 'data-ready': '' });
    s = apply(s, [set(s, 'n_card', { 'data-track': 'card' })]);
    expect(node(s, 'n_card').dataAttributes).toEqual({ 'data-track': 'card' });
    s = apply(s, [set(s, 'n_card', {})]);
    expect(node(s, 'n_card')).not.toHaveProperty('dataAttributes');
    s = apply(s, [set(s, 'n_card', { 'data-x': 'y' })]);
    s = apply(s, [set(s, 'n_card', null)]);
    expect(node(s, 'n_card')).not.toHaveProperty('dataAttributes');
  });

  it('takes them on text, images, buttons, icons and dividers too', () => {
    const s0 = page();
    const s = apply(
      s0,
      ['n_title', 'n_photo', 'n_button', 'n_icon', 'n_rule'].map((id) => set(s0, id, { 'data-id': id }))
    );
    for (const id of ['n_title', 'n_photo', 'n_button', 'n_icon', 'n_rule']) expect(node(s, id).dataAttributes).toEqual({ 'data-id': id });
  });

  it('refuses a reserved or malformed name, a value that is not text, and a node with no element of its own', () => {
    const s = page();
    rejects(() => apply(s, [set(s, 'n_card', { 'data-so-node': 'x' })]), /used by the site itself/);
    rejects(() => apply(s, [set(s, 'n_card', { 'data-appear': 'fade' })]), /used by the site itself/);
    rejects(() => apply(s, [set(s, 'n_card', { 'data-Track': 'x' })]), /lower case/);
    rejects(() => apply(s, [set(s, 'n_card', { 'data-a': 3 })]), /is text/);
    rejects(() => apply(s, [set(s, 'n_card', 'data-a')]), /object of names and values/);
    const placed = home(s).rootIds.find((id) => home(s).nodes[id].kind === 'instance')!;
    rejects(() => apply(s, [set(s, placed, { 'data-a': '' })]), /containers, text, images, buttons, icons and dividers/);
    // Nothing of a refused batch is kept.
    rejects(() => apply(s, [set(s, 'n_title', { 'data-a': 'kept?' }), set(s, 'n_card', { 'data-so-x': '' })]), /used by the site itself/);
    expect(node(s, 'n_title')).not.toHaveProperty('dataAttributes');
  });

  it('refuses a change to a locked element, or one inside it', () => {
    const s0 = page();
    const s = apply(s0, [{ type: 'node.setLocked', owner: owner(s0), nodeId: 'n_card', locked: true }]);
    rejects(() => apply(s, [set(s, 'n_card', { 'data-a': '' })]), /locked/i);
    rejects(() => apply(s, [set(s, 'n_title', { 'data-a': '' })]), /locked/i);
    // Clearing them is a change too.
    const tagged = apply(s0, [set(s0, 'n_card', { 'data-a': '' })]);
    const held = apply(tagged, [{ type: 'node.setLocked', owner: owner(tagged), nodeId: 'n_card', locked: true }]);
    rejects(() => apply(held, [set(held, 'n_card', null)]), /locked/i);
    expect(node(held, 'n_card').dataAttributes).toEqual({ 'data-a': '' });
  });

  it('keeps a container with data attributes from being ungrouped, since a script may find it by them', () => {
    const s0 = page();
    // A plain box inside the card, holding its icon: ungroupable but for its data attributes.
    home(s0).nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: ['n_icon'] } as ElementNode;
    (home(s0).nodes.n_card as ElementNode).children = ['n_title', 'n_photo', 'n_button', 'n_box'];
    expect(() => apply(s0, [{ type: 'node.unwrap', owner: owner(s0), nodeIds: ['n_box'] }])).not.toThrow();
    const s = apply(s0, [set(s0, 'n_box', { 'data-track': 'card' })]);
    rejects(() => apply(s, [{ type: 'node.unwrap', owner: owner(s), nodeIds: ['n_box'] }]), /data attributes/);
  });

  it('keeps them on a design’s element the AI builds, and refuses a reserved one there', () => {
    const s = createStarterState('blank', 'Blank', false);
    const nodes = (attrs: Record<string, string>) => [
      { kind: 'element', id: 'root', tag: 'section', children: ['title', 'mark'], dataAttributes: attrs },
      { kind: 'text', id: 'title', tag: 'h2', text: 'Hi' },
      { kind: 'icon', id: 'mark', icon: 'sparkles', dataAttributes: { 'data-icon': 'spark' } }
    ];
    const made = applyOperations(s, [
      parse({ type: 'component.upsert', name: 'Tracked', properties: {}, nodes: nodes({ 'data-track': 'promo' }) })
    ]);
    const def = made.state.components[made.results[0].definitionId as string];
    expect(def.tree!.nodes.root.dataAttributes).toEqual({ 'data-track': 'promo' });
    expect(def.tree!.nodes.mark.dataAttributes).toEqual({ 'data-icon': 'spark' });
    const files = [...generateProject(made.state).values()].join('\n');
    expect(files).toContain('data-track={"promo"}');
    expect(() =>
      applyOperations(s, [parse({ type: 'component.upsert', name: 'Tracked', properties: {}, nodes: nodes({ 'data-so-x': '' }) })])
    ).toThrow(/used by the site itself/);
  });
});

describe('a document holding data attributes', () => {
  it('reports a map a hand edit left invalid, and on a node that renders no element of its own', () => {
    const s = page();
    node(s, 'n_title').dataAttributes = { 'data-ok': '', 'data-track': 'title' };
    expect(validateState(s).filter((d) => d.code === 'DATA_ATTRIBUTES_INVALID')).toEqual([]);
    node(s, 'n_card').dataAttributes = { 'data-so-node': 'x' };
    const placed = home(s).rootIds.find((id) => home(s).nodes[id].kind === 'instance')!;
    home(s).nodes[placed].dataAttributes = { 'data-a': '' };
    const found = validateState(s).filter((d) => d.code === 'DATA_ATTRIBUTES_INVALID');
    expect(found.map((d) => [d.nodeId, d.severity])).toEqual(
      expect.arrayContaining([
        ['n_card', 'error'],
        [placed, 'error']
      ])
    );
    expect(found.find((d) => d.nodeId === 'n_card')!.message).toMatch(/used by the site itself/);
  });
});

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Server-render Home as the exported site (or, with `instrument`, the editor's preview) renders it. */
async function renderHome(s: ProjectState, opts: { instrument?: boolean } = {}): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'data-attributes-'));
  roots.push(dir);
  const stub = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };
  const paths = stub('app-paths.js', 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = stub(
    'app-navigation.js',
    'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {}; export const snapshot = () => {};\n'
  );
  const state = stub(
    'app-state.js',
    'export const page = { url: new URL("https://example.com/"), status: 200, error: null, params: {}, data: {}, route: { id: "/" } };\n'
  );
  for (const [path, source] of generateProject(s, opts)) {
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
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/^\s*import\s+(["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/(["'])\$app\/state\1/g, JSON.stringify(state))
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/+page.svelte.js'))).default as Component<Record<string, unknown>>;
  return render(Page, { props: { children: () => {} } }).body.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * The start tag of the element carrying `marker` (a data-id), as rendered: attribute values are quoted, and the server
 * render writes `<` in one as &lt; but may leave `>`, so a tag is read attribute by attribute.
 */
const tagWith = (html: string, marker: string) =>
  html.match(/<[a-z][a-z0-9]*(?:\s+[^\s"'>/=]+(?:="[^"]*")?)*\s*\/?>/g)?.find((t) => t.includes(`data-id="${marker}"`));

describe('data attributes in the generated site', () => {
  const tricky = `say "hi" & {bye} <b>x</b> \\ it's </script> \u2028 next`;

  function tagged(): ProjectState {
    const s0 = page();
    return apply(s0, [
      set(s0, 'n_card', { 'data-z': 'last', 'data-id': 'card', 'data-a': 'first', 'data-flag': '' }),
      set(s0, 'n_title', { 'data-id': 'title', 'data-note': tricky }),
      ...['n_photo', 'n_button', 'n_icon', 'n_rule'].map((id) => set(s0, id, { 'data-id': id.slice(2) }))
    ]);
  }

  it('writes them as literals in name order, the same in the preview and the export', () => {
    const s = tagged();
    for (const instrument of [false, true]) {
      const source = generateProject(s, { instrument }).get(pageFile(home(s)))!;
      expect(source).toContain(' data-a={"first"} data-flag={""} data-id={"card"} data-z={"last"}');
      // `<` can never close a script early; everything else is a JSON string.
      expect(source).toContain(`data-note=${`{${JSON.stringify(tricky).replace(/</g, '\\u003c')}}`}`);
    }
    // Insertion order makes no difference to the markup.
    const s2 = page();
    const reversed = apply(s2, [set(s2, 'n_card', { 'data-flag': '', 'data-z': 'last', 'data-a': 'first', 'data-id': 'card' })]);
    const line = (st: ProjectState) =>
      generateProject(st)
        .get(pageFile(home(st)))!
        .split('\n')
        .find((l) => l.includes('data-id={"card"}'));
    expect(line(reversed)).toBe(line(s));
  });

  it('renders each native element with them, escaped, and an empty one bare, in the clean export', async () => {
    const html = await renderHome(tagged());
    const card = tagWith(html, 'card')!;
    expect(card).toMatch(/^<div\b/);
    expect(card).toContain('data-a="first" data-flag="" data-id="card" data-z="last"');
    const title = tagWith(html, 'title')!;
    expect(title).toMatch(/^<h3\b/);
    expect(title).toContain('data-note="say &quot;hi&quot; &amp; {bye} &lt;b>x&lt;/b> \\ it\'s &lt;/script> \u2028 next"');
    expect(tagWith(html, 'button')).toMatch(/^<a\b[^>]*href="https:\/\/example\.com"/);
    expect(tagWith(html, 'rule')).toMatch(/^<hr\b/);
    expect(tagWith(html, 'icon')).toBeDefined();
    expect(tagWith(html, 'photo')).toBeDefined();
    // The export carries none of the editor's own marks.
    expect(html).not.toMatch(/data-so-(node|ctx)=/);
  });

  it('renders them in the preview beside the editor’s own marks', async () => {
    const html = await renderHome(tagged(), { instrument: true });
    expect(tagWith(html, 'card')).toContain('data-a="first" data-flag="" data-id="card" data-z="last"');
    expect(html).toMatch(/data-so-node=/);
  });

  it('leaves out a stored entry a hand edit made invalid rather than writing it', () => {
    const s = tagged();
    node(s, 'n_card').dataAttributes = { 'data-so-node': 'spoof', 'data-ok': 'yes' };
    const source = generateProject(s).get(pageFile(home(s)))!;
    expect(source).toContain('data-ok={"yes"}');
    expect(source).not.toContain('data-so-node={"spoof"}');
  });
});

describe('data attributes as theme content and for the AI', () => {
  it('keeps them literal when theme content is placed: no placeholder in them is filled in', () => {
    const s = page();
    const placed = resolveRefs(
      s,
      { id: 'pack', media: [] } as never,
      { id: 'n_x', kind: 'text', text: 'On {pageTitle}', dataAttributes: { 'data-page': '{pageTitle}', 'data-pic': '@media:hero' } },
      { pageTitle: 'About' }
    ) as TextNode;
    expect(placed.text).toBe('On About');
    expect(placed.dataAttributes).toEqual({ 'data-page': '{pageTitle}', 'data-pic': '@media:hero' });
    // A list item whose fields share those names is ordinary content, filled in as any other.
    const item = resolveRefs(
      s,
      { id: 'pack', media: [] } as never,
      { id: 'i1', kind: 'card', dataAttributes: 'On {pageTitle}' },
      {
        pageTitle: 'About'
      }
    ) as { dataAttributes: string };
    expect(item.dataAttributes).toBe('On About');
    // Even one whose kind is a native kind's and whose field holds text by name: its names are not data- names.
    const lookalike = resolveRefs(
      s,
      { id: 'pack', media: [] } as never,
      { id: 'i2', kind: 'text', dataAttributes: { alt: 'On {pageTitle}' } },
      { pageTitle: 'About' }
    ) as { dataAttributes: { alt: string } };
    expect(lookalike.dataAttributes.alt).toBe('On About');
    const mixed = resolveRefs(
      s,
      { id: 'pack', media: [] } as never,
      { id: 'i3', kind: 'text', dataAttributes: { 'data-a': 'On {pageTitle}', alt: 'On {pageTitle}' } },
      { pageTitle: 'About' }
    ) as { dataAttributes: Record<string, string> };
    expect(mixed.dataAttributes).toEqual({ 'data-a': 'On About', alt: 'On About' });
  });

  it('shows them in the AI’s view of an element', () => {
    const s0 = page();
    const s = apply(s0, [set(s0, 'n_title', { 'data-track': 'title' })]);
    expect(compactNode(s, home(s), 'n_title')).toMatchObject({ dataAttributes: { 'data-track': 'title' } });
    expect(compactNode(s, home(s), 'n_photo')).not.toHaveProperty('dataAttributes');
  });

  /** A run's host over a project the engine changes as the tools ask. */
  function aiHost(state: ProjectState, at: { selection?: unknown; definitionTarget?: unknown }) {
    let now = state;
    let revision = 1;
    const host = {
      state: () => now,
      revision: () => revision,
      apply: async (ops: EditOperation[]) => {
        now = applyOperations(now, ops).state;
        return { ok: true, revision: ++revision, results: [] };
      },
      selection: () => at.selection ?? null,
      definitionTarget: () => at.definitionTarget ?? null
    } as unknown as ToolHost;
    return { host, now: () => now };
  }

  it('lets a focused run set a selected heading’s data attributes, and refuses a reserved name', async () => {
    const s = page();
    const target = { owner: owner(s), nodeId: 'n_title' };
    const tool = selectionTools(s, target)!.find((t) => t.name === 'update_selected_props')!;
    expect((tool.parameters as { properties: Record<string, unknown> }).properties).toHaveProperty('dataAttributes');
    const { host, now } = aiHost(s, { selection: target });
    const ok = await runSelectionTool('update_selected_props', { dataAttributes: [{ name: 'data-track', value: 'hero' }] }, host, 'c1');
    expect(ok.ok).toBe(true);
    expect(node(now(), 'n_title').dataAttributes).toEqual({ 'data-track': 'hero' });
    await expect(
      runSelectionTool('update_selected_props', { dataAttributes: [{ name: 'data-so-node', value: 'x' }] }, host, 'c2')
    ).rejects.toThrow(/used by the site itself/);
    // A name sent twice is refused before anything is applied.
    const twice = await runSelectionTool(
      'update_selected_props',
      {
        dataAttributes: [
          { name: 'data-a', value: '' },
          { name: 'data-a', value: 'x' }
        ]
      },
      host,
      'c3'
    );
    expect(twice.ok).toBe(false);
    expect(JSON.stringify(twice.content)).toContain('data-a is listed twice');
    expect(node(now(), 'n_title').dataAttributes).toEqual({ 'data-track': 'hero' });
    // A name that is no data attribute's, even one an object holds specially, is refused, never an empty list that clears.
    await expect(
      runSelectionTool('update_selected_props', { dataAttributes: [{ name: '__proto__', value: 'x' }] }, host, 'c4')
    ).rejects.toThrow(/isn’t a data attribute’s name/);
    expect(node(now(), 'n_title').dataAttributes).toEqual({ 'data-track': 'hero' });
  });

  it('lets a focused run set them on a design’s element', async () => {
    const s = createStarterState('blank', 'Blank', false);
    const made = applyOperations(s, [
      parse({
        type: 'component.upsert',
        name: 'Tracked',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['title'] },
          { kind: 'text', id: 'title', tag: 'h2', text: 'Hi' }
        ]
      })
    ]);
    const id = made.results[0].definitionId as string;
    const target = { definitionId: id, nodeId: 'title' };
    const tool = definitionTools(made.state, target)!.find((t) => t.name === 'edit_definition_node')!;
    expect((tool.parameters as { properties: Record<string, unknown> }).properties).toHaveProperty('dataAttributes');
    const { host, now } = aiHost(made.state, { definitionTarget: target });
    const r = await runDefinitionTool(
      'edit_definition_node',
      { nodeId: 'title', dataAttributes: [{ name: 'data-track', value: 'promo' }] },
      host,
      'c1'
    );
    expect(r.ok).toBe(true);
    expect(now().components[id].tree!.nodes.title.dataAttributes).toEqual({ 'data-track': 'promo' });
  });
});
