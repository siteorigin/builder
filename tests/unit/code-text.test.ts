/**
 * Text a code component marks as showing one of its properties, or one list item's field (#1074): the editor's
 * preview gives its placement the hook it marks the text with and the website gives none, so only the preview carries
 * a marker; the editor resolves a marked element to the property or item field it shows; the code check holds each
 * marker to the hook and to the component's text properties; and typing over it is the inspector's own edit, one step
 * of History.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import type { EditOperation } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, PropSchema, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { parseCodeText } from '@shared/code-text';
import { checkSvelteSource, withoutCodeMarkers } from '../../src/main/codecheck';
import { carriesCodeMarker } from '../../src/main/export';
import { isCodeMarker } from '@shared/code-markers';
import { ProjectSession } from '../../src/main/project/session';
import { codeTextShown, codeTextTarget, type CodeTextTarget } from '@shared/model';

const SOURCE = `<script>
\timport SoRichText from '../runtime/RichText.svelte';
\tlet { heading = '', body = [], features = [], featured = {}, so_text } = $props();
</script>

<section class="services">
\t<h2 class="services__heading" data-so-text={so_text?.('heading')}>{heading}</h2>
\t<SoRichText value={body} data-so-text={so_text?.('body')} />
\t<p class="services__featured" data-so-text={so_text?.('featured.title')}>{featured.title}</p>
\t<ul>
\t\t{#each features as feature (feature.id)}
\t\t\t<li><h3 data-so-text={so_text?.('features.title', feature.id)}>{feature.title}</h3></li>
\t\t{/each}
\t</ul>
</section>
`;

const PROPERTIES: Record<string, PropSchema> = {
  heading: { type: 'string', label: 'Heading', default: 'Our services' },
  body: { type: 'richtext', label: 'Intro', default: [{ type: 'p', spans: [{ text: 'What we do best.' }] }], codeForm: 'blocks' },
  features: {
    type: 'list',
    label: 'Features',
    itemLabel: 'Feature',
    fields: { title: { type: 'string', label: 'Title', default: 'A feature' }, count: { type: 'number', label: 'Count', default: 1 } },
    default: [
      { id: 'f1', title: 'Planning', count: 1 },
      { id: 'f2', title: 'Building', count: 2 }
    ]
  },
  size: { type: 'number', label: 'Size', default: 3 },
  notes: { type: 'richtext', label: 'Notes', default: [] },
  featured: {
    type: 'object',
    label: 'Featured card',
    fields: { title: { type: 'string', label: 'Title', default: 'A highlight' }, count: { type: 'number', label: 'Count', default: 1 } },
    default: { title: 'Planning first', count: 3 }
  }
};

/** Home with a placed code component that marks its heading, its intro and each feature's title. */
function services(source = SOURCE, properties = PROPERTIES) {
  let s: ProjectState = createStarterState('business', 'Code Text', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const made = applyOperations(s, [{ type: 'component.createCode', name: 'Services', source, properties }]);
  const defId = made.results[0].definitionId as string;
  s = made.state;
  const placed = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: defId } as EditOperation]);
  const node = placed.results[0].nodeId as string;
  // The placement's own copy of the list, under item IDs of its own.
  const ids = ((placed.state.pages[owner.id].nodes[node] as InstanceNode).props.features as Array<{ id: string }>).map((it) => it.id);
  return { s: placed.state, owner, defId, node, ids };
}

const homeFile = 'src/routes/+page.svelte';
const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Server-render Home as the website builds it, or as the editor's preview shows it. */
async function renderHome(s: ProjectState, instrument: boolean): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'code-text-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, 'export const beforeNavigate = () => {}; export const afterNavigate = () => {};\n');
  for (const [path, source] of generateProject(s, { instrument })) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte')
      ? compile(source, { filename: path, generate: 'server', runes: true, css: 'external' }).js.code
      : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/^\s*import\s+['"][^'"]+\.css['"];?\s*$/gm, '')
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, `${homeFile}.js`))).default as Component<Record<string, unknown>>;
  return render(Page, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
}

describe('only the editor’s preview carries text markers', () => {
  it('gives the hook to a code placement that marks text, in the preview only', () => {
    const { s } = services();
    const dev = generateProject(s, { instrument: true }).get(homeFile)!;
    // On the placement itself: the theme's sections on Home are given it too.
    const placementIn = (page: string) => page.match(/<C_code_services_\w+\n[\s\S]*?\/>/)?.[0];
    expect(placementIn(dev)).toContain(`so_text={(path, item) => (item == null ? path : path + '#' + item)}`);
    const clean = generateProject(s, { instrument: false }).get(homeFile)!;
    expect(clean).not.toContain('so_text');
    // Code that marks no text is given no hook, though the theme's sections beside it, which mark theirs, are.
    const plain = services(SOURCE.replaceAll(/ data-so-text=\{so_text\?\.\([^)]*\)\}/g, '').replace(', so_text }', ' }'));
    const page = generateProject(plain.s, { instrument: true }).get(homeFile)!;
    const placement = placementIn(page);
    expect(placement).toContain('heading={"Our services"}');
    expect(placement).not.toContain('so_text');
    expect(page).toContain(`so_text={(path, item) => (item == null ? path : path + '#' + item)}`);
  });

  it('marks the heading, the intro and each item’s field in the preview, and nothing in the website', async () => {
    const { s, ids } = services();
    const dev = await renderHome(s, true);
    expect(dev).toMatch(/<h2 class="services__heading[^"]*" data-so-text="heading">Our services<\/h2>/);
    expect(dev).toMatch(/<div class="so-rich[^"]*" data-so-text="body">/);
    expect(dev).toContain(`<p class="services__featured" data-so-text="featured.title">Planning first</p>`);
    expect(dev).toContain(`<h3 data-so-text="features.title#${ids[0]}">Planning</h3>`);
    expect(dev).toContain(`<h3 data-so-text="features.title#${ids[1]}">Building</h3>`);
    const site = await renderHome(s, false);
    expect(site).toContain('Our services');
    expect(site).toContain('What we do best.');
    expect(site).toContain('Building');
    expect(site).not.toContain('data-so-text');
  });
});

describe('the editor names the text a marked element shows', () => {
  const desc = (owner: OwnerRef, node: string, bind: string) => ({ ctx: `${owner.kind}:${owner.id}`, node, items: '', bind });

  it('resolves a marker to the placement’s property, or one item’s field of its list, with the value shown', () => {
    const { s, owner, node, ids } = services();
    const heading = codeTextTarget(s, desc(owner, node, 'heading'));
    expect(heading).toEqual({ owner, nodeId: node, prop: 'heading', rich: false, label: 'Heading' });
    // The property's default while the placement has no value of its own, then the placement's.
    expect(codeTextShown(s, heading!)).toBe('Our services');
    const own = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId: node, prop: 'heading', value: 'What we offer' }]).state;
    expect(codeTextShown(own, heading!)).toBe('What we offer');

    const second = codeTextTarget(s, desc(owner, node, `features.title#${ids[1]}`));
    expect(second).toEqual({ owner, nodeId: node, prop: 'features', field: 'title', itemId: ids[1], rich: false, label: 'Title' });
    expect(codeTextShown(s, second!)).toBe('Building');

    const body = codeTextTarget(s, desc(owner, node, 'body'));
    expect(body).toMatchObject({ prop: 'body', rich: true });
    expect(codeTextShown(s, body!)).toEqual(PROPERTIES.body.default);

    // One field of an object, named by no item (#1776): the object's default for it, then the placement's own.
    const featured = codeTextTarget(s, desc(owner, node, 'featured.title'));
    expect(featured).toEqual({ owner, nodeId: node, prop: 'featured', field: 'title', rich: false, label: 'Featured card title' });
    expect(codeTextShown(s, featured!)).toBe('Planning first');
    const objectOwn = applyOperations(s, [
      { type: 'instance.setProp', owner, nodeId: node, prop: 'featured', field: 'title', value: 'Design first' }
    ]).state;
    expect(codeTextShown(objectOwn, featured!)).toBe('Design first');
    // An object the placement stores without the field shows the object's default for it, as the site fills it in, or
    // else the field's.
    const partial = structuredClone(s);
    (partial.pages[owner.id].nodes[node] as InstanceNode).props.featured = { count: 2 };
    expect(codeTextShown(partial, featured!)).toBe('Planning first');
    const def = partial.components[(partial.pages[owner.id].nodes[node] as InstanceNode).definitionId];
    (def.properties.featured as { default: Record<string, unknown> }).default = { count: 3 };
    expect(codeTextShown(partial, featured!)).toBe('A highlight');
  });

  it('names nothing the page cannot be typed into', () => {
    const { s, owner, node, ids } = services();
    const none = (bind: string, st = s, ctx = `page:${owner.id}`) => expect(codeTextTarget(st, { ctx, node, bind }), bind).toBeNull();
    // Not declared, not text, rich text given as paragraphs, a list itself, an item it does not have, a field without
    // its item and a property with one.
    for (const bind of [
      'subtitle',
      'size',
      'notes',
      'features',
      'features.title#gone',
      `features.count#${ids[0]}`,
      'features.title',
      `heading#${ids[0]}`,
      `features.title.x#${ids[0]}`,
      ''
    ])
      none(bind);
    // An object itself, a field of it that is not text or that it lacks, an object's field named with an item, and a
    // field of a property that is neither a list nor an object.
    for (const bind of ['featured', 'featured.count', 'featured.subtitle', `featured.title#${ids[0]}`, 'heading.title']) none(bind);
    // A placement inside another component's design.
    none('heading', s, `page:${owner.id}|${node}`);
    // A value read from a collection entry.
    const bound = structuredClone(s);
    (bound.pages[owner.id].nodes[node] as InstanceNode).props.heading = { $entry: 'title' } as never;
    none('heading', bound);
    (bound.pages[owner.id].nodes[node] as InstanceNode).props.featured = { $entry: 'title' } as never;
    none('featured.title', bound);
    // A list filled from a collection, or worked out from a collection's entries.
    const connected = structuredClone(s);
    (connected.pages[owner.id].nodes[node] as InstanceNode).listSources = { features: { collection: 'posts' } } as never;
    none(`features.title#${ids[1]}`, connected);
    const fed = structuredClone(s);
    (
      (fed.components[(fed.pages[owner.id].nodes[node] as InstanceNode).definitionId] as ComponentDefinition).properties.features as {
        feed?: string;
      }
    ).feed = 'entries';
    none(`features.title#${ids[1]}`, fed);
  });

  it('reads a marker’s value as the preview writes it, an item ID with any character in it included', () => {
    expect(parseCodeText('heading')).toEqual({ prop: 'heading' });
    expect(parseCodeText('features.title#a#b c')).toEqual({ prop: 'features', field: 'title', itemId: 'a#b c' });
    // A field with no item is an object's, as far as the value says.
    expect(parseCodeText('featured.title')).toEqual({ prop: 'featured', field: 'title' });
    // A theme's property may hold underscores.
    expect(parseCodeText('hero_title')).toEqual({ prop: 'hero_title' });
    for (const bad of ['', '#x', 'features.title#', 'a.b.c#x', 'bad-name', 'heading#x', 'features.bad-name#x', '_x'])
      expect(parseCodeText(bad), bad).toBeNull();
  });
});

describe('the website’s build takes text markers out of the code too', () => {
  it('cuts each one, written out or through the hook, and leaves words that only mention one', async () => {
    const clean = await withoutCodeMarkers(SOURCE.replace(`data-so-text={so_text?.('heading')}`, 'data-so-text="heading"'));
    expect(clean).not.toContain('data-so-text');
    expect(clean).toContain('<h2 class="services__heading">{heading}</h2>');
    expect(clean).toContain('<SoRichText value={body} />');
    const said = '<p>Mark text with data-so-text.</p>\n';
    expect(await withoutCodeMarkers(said)).toBe(said);
  });

  it('takes the hook out of $props() with them, however the code lists it, and leaves ordinary Svelte (#1538)', async () => {
    const clean = await withoutCodeMarkers(SOURCE);
    expect(clean).not.toContain('so_text');
    expect(clean).toContain("let { heading = '', body = [], features = [], featured = {} } = $props();");
    const code = (pattern: string, markup = '') =>
      `<script>\n\tlet ${pattern} = $props();\n</script>\n<p data-so-text={so_text?.('heading')}>a</p>${markup}\n`;
    for (const [written, shipped] of [
      ['{ so_text, heading }', '{ heading }'],
      ['{ heading, so_text, so_o }', '{ heading, so_o }'],
      ['{ so_text }', '{}'],
      ['{ so_text, ...rest }', '{ ...rest }'],
      ['{\n\t\theading,\n\t\tso_text,\n\t\tso_o\n\t}', '{\n\t\theading,\n\t\tso_o\n\t}'],
      ['{\r\n\t\theading,\r\n\t\tso_text,\r\n\t\tso_o\r\n\t}', '{\r\n\t\theading,\r\n\t\tso_o\r\n\t}'],
      ['{\n\t\theading,\n\t\tso_text\n\t}', '{\n\t\theading\n\t}'],
      ['{ heading, so_text = undefined }', '{ heading }'],
      ['{ so_text, }', '{}'],
      ['{ heading, so_text = null }', '{ heading }'],
      ['{ so_text /* a, b */, ...rest }', '{  /* a, b */ ...rest }'],
      ['{ heading, /* a, b */ so_text }', '{ heading, /* a, b */ }'],
      ['{\n\t\theading,\n\t\t// The hook, here\n\t\tso_text\n\t}', '{\n\t\theading,\n\t\t// The hook, here\n\t}']
    ]) {
      const out = await withoutCodeMarkers(code(written));
      expect(out, written).toBe(`<script>\n\tlet ${shipped} = $props();\n</script>\n<p>a</p>\n`);
      expect(() => compile(out, { generate: 'server', runes: true }), written).not.toThrow();
    }
    // The separator is looked for after the property alone: a comment there never leads to a comma further on.
    const later = `<script>\n\tlet { heading, so_text /* hook */ } = $props();\n\tconst labels = [1 /* first */, 2];\n</script>\n<p data-so-text={so_text?.('heading' /* marker */, )}>{heading}{labels}</p>\n`;
    expect(await withoutCodeMarkers(later)).toBe(
      '<script>\n\tlet { heading /* hook */ } = $props();\n\tconst labels = [1 /* first */, 2];\n</script>\n<p>{heading}{labels}</p>\n'
    );
    // A property of something else only shares the name.
    expect(await withoutCodeMarkers('<script>let { so_text, note } = $props();</script>\n<p>{note.so_text}</p>\n')).toBe(
      '<script>let { note } = $props();</script>\n<p>{note.so_text}</p>\n'
    );
    const typed = await withoutCodeMarkers(
      `<script lang="ts">\n\tlet { so_text, heading }: { so_text?: Function; heading: string } = $props();\n</script>\n<p data-so-text={so_text?.('heading')}>{heading}</p>\n`
    );
    expect(typed).toBe(
      '<script lang="ts">\n\tlet { heading }: { so_text?: Function; heading: string } = $props();\n</script>\n<p>{heading}</p>\n'
    );
    // Under another name, the same hook.
    expect(
      await withoutCodeMarkers(
        `<script>let { so_text: mark, heading } = $props();</script>\n<p data-so-text={mark?.('heading')}>{heading}</p>\n`
      )
    ).toBe('<script>let { heading } = $props();</script>\n<p>{heading}</p>\n');
    // Taken and never used, it is still the editor's.
    expect(await withoutCodeMarkers('<script>let { so_text, heading } = $props();</script>\n<p>{heading}</p>\n')).toBe(
      '<script>let { heading } = $props();</script>\n<p>{heading}</p>\n'
    );
  });

  it('keeps the hook where the code still reads it, and words that only mention it (#1538)', async () => {
    for (const markup of ['<p>{typeof so_text}</p>', '<p class:so_text>b</p>', '<p style:so_text>b</p>']) {
      const out = await withoutCodeMarkers(
        `<script>let { so_text } = $props();</script>\n<p data-so-text={so_text?.('heading')}>a</p>\n${markup}\n`
      );
      expect(out, markup).toBe(`<script>let { so_text } = $props();</script>\n<p>a</p>\n${markup}\n`);
    }
    for (const source of [
      '<script>let { so_text: mark } = $props();</script>\n<p>{typeof mark}</p>\n',
      '<script>let { so_text: store } = $props();</script>\n<p>{String($store)}</p>\n',
      '<script lang="ts">const { so_text }: { readonly so_text: unique symbol } = $props();\ntype Config = { [so_text]: string };</script>\n<p>b</p>\n'
    ])
      expect(await withoutCodeMarkers(source), source).toBe(source);
    for (const script of ["let { so_text, label = so_text?.('label') } = $props();", 'let { so_text = hook() } = $props();']) {
      const source = `<script>${script}</script>\n<p>b</p>\n`;
      expect(await withoutCodeMarkers(source), script).toBe(source);
    }
    const said = '<p>Mark text with so_text.</p>\n';
    expect(await withoutCodeMarkers(said)).toBe(said);
  });

  it('is one of the editor’s code markers, so both exports refuse a build that still writes one', () => {
    expect(isCodeMarker('data-so-text')).toBe(true);
    expect(carriesCodeMarker('<h2 data-so-text="heading">Hello</h2>')).toBe(true);
    expect(carriesCodeMarker('<p>Mark text with data-so-text.</p>')).toBe(false);
  });
});

describe('the code check holds text markers to the hook and to the component’s text', () => {
  const contract = { parts: { root: { nodeId: 'root', label: 'Root' } }, properties: PROPERTIES };
  const errors = async (source: string, known = true) =>
    (await checkSvelteSource(source, { contract: known ? contract : { parts: contract.parts } }))
      .filter((p) => p.severity === 'error')
      .map((p) => p.message);
  const mark = (attr: string) => SOURCE.replace(`data-so-text={so_text?.('heading')}`, attr);

  it('accepts text marked through the hook, a list item’s field with its item, an object’s field without one', async () => {
    expect(await errors(SOURCE)).toEqual([]);
  });

  it('refuses a marker the published site would carry: written out, not through the hook, or a hook with a default', async () => {
    expect(await errors(mark('data-so-text="heading"'))).toEqual([expect.stringContaining('published site')]);
    expect(await errors(mark('data-so-text={heading}'))).toEqual([expect.stringContaining("through the placement's hook")]);
    expect(await errors(SOURCE.replace(', so_text }', ' }'))).toEqual(
      expect.arrayContaining([expect.stringContaining('so_text taken from $props()')])
    );
    expect(await errors(SOURCE.replace(', so_text }', ', so_text = (p) => p }'))).toEqual([
      expect.stringContaining('Give so_text no default')
    ]);
    expect(await errors(mark(`data-so-text={so_text('heading')}`))).toEqual([expect.stringContaining('Call so_text with ?.')]);
    expect(await errors(mark(`{...{ 'data-so-text': so_text?.('heading') }}`))).toEqual(
      expect.arrayContaining([expect.stringContaining('attribute of its own')])
    );
    expect(await errors(mark('DATA-SO-TEXT="heading"'))).toEqual([expect.stringContaining('published site')]);
  });

  it('follows the hook under another name, and refuses it anywhere but the call that marks text', async () => {
    const aliased = SOURCE.replace(', so_text }', ', so_text: mark }').replaceAll('so_text?.(', 'mark?.(');
    expect(await errors(aliased)).toEqual([]);
    expect(await errors(aliased.replace(`mark?.('heading')`, `mark('heading')`))).toEqual([expect.stringContaining('Call mark with ?.')]);
    // Handed to a component the code places (by name, in a spread), replaced, or passed on, it could write a marker
    // into the published site or have that component's text name this one's properties.
    const onward = 'never pass it on or replace it';
    for (const [what, source] of [
      ['given by name', SOURCE.replace('</section>', '\t<SoRichText value={body} so_text={so_text} />\n</section>')],
      ['a stand-in', SOURCE.replace('</section>', '\t<SoRichText value={body} so_text={(p) => p} />\n</section>')],
      ['in a spread', SOURCE.replace('</section>', '\t<SoRichText value={body} {...{ so_text }} />\n</section>')],
      ['replaced', SOURCE.replace('</script>', '\tso_text ??= (p) => p;\n</script>')],
      ['passed to a function', SOURCE.replace('</script>', '\tconst keep = (f) => f;\n\tconst kept = keep(so_text);\n</script>')]
    ] as const) {
      const found = await errors(source);
      expect(found.length, what).toBeGreaterThan(0);
      for (const m of found) expect(m, what).toContain(onward);
    }
    // Only the name is shared: a property of something else, a name the code gives its own values under the hook's
    // alias, or a type.
    expect(await errors(SOURCE.replace('</script>', '\tconst note = { so_text: 1 };\n\tconst other = note.so_text;\n</script>'))).toEqual(
      []
    );
    expect(await errors(aliased.replace('</script>', '\tconst titles = $derived(features.map((mark) => mark.title));\n</script>'))).toEqual(
      []
    );
    expect(
      await errors(
        aliased
          .replace('</script>', '\tconst names = $derived(features.map((mark) => String(mark)));\n</script>')
          .replace(
            '</section>',
            '\t<SoRichText value={body} label={features.mark} />\n\t{#each features as mark}{String(mark)}{/each}\n</section>'
          )
      )
    ).toEqual([]);
    const typed = SOURCE.replace(
      '<script>',
      '<script lang="ts">\n\ttype Hook = (path: string, item?: string) => string;\n\tinterface Marks { so_text?: Hook }\n\tconst none: Marks = {};'
    );
    expect(await errors(typed)).toEqual([]);
  });

  it('names a marker naming no text property or field, with or without its item, or not written out', async () => {
    expect(await errors(mark(`data-so-text={so_text?.('subtitle')}`))).toEqual([
      expect.stringContaining('“subtitle” is not one of the component’s properties')
    ]);
    expect(await errors(mark(`data-so-text={so_text?.('size')}`))).toEqual([expect.stringContaining('“size” is not text')]);
    expect(await errors(mark(`data-so-text={so_text?.('notes')}`))).toEqual([expect.stringContaining('as blocks')]);
    expect(await errors(mark(`data-so-text={so_text?.('features.subtitle', 'x')}`))).toEqual([
      expect.stringContaining('“features” items have no “subtitle” field')
    ]);
    expect(await errors(mark(`data-so-text={so_text?.('heading.title', 'x')}`))).toEqual([
      expect.stringContaining('“heading” is not a list')
    ]);
    expect(await errors(SOURCE.replace(`so_text?.('features.title', feature.id)`, `so_text?.('features.title')`))).toEqual([
      expect.stringContaining("item's ID")
    ]);
    expect(await errors(mark(`data-so-text={so_text?.('heading', 'x')}`))).toEqual([expect.stringContaining('without an item')]);
    // An object's field names no item, and a field it lacks or that is not text is named as for a list (#1776).
    expect(await errors(mark(`data-so-text={so_text?.('featured.title', 'x')}`))).toEqual([
      expect.stringContaining('“featured” is an object, not a list')
    ]);
    expect(await errors(mark(`data-so-text={so_text?.('featured.subtitle')}`))).toEqual([
      expect.stringContaining('“featured” has no “subtitle” field')
    ]);
    expect(await errors(mark(`data-so-text={so_text?.('featured.count')}`))).toEqual([expect.stringContaining('is not text')]);
    for (const extra of [`feature.id, 2`, `null`, `undefined`])
      expect(
        await errors(SOURCE.replace(`so_text?.('features.title', feature.id)`, `so_text?.('features.title', ${extra})`)),
        extra
      ).toEqual([expect.stringContaining("item's ID")]);
    expect(await errors(mark(`data-so-text={so_text?.(which)}`))).toEqual([expect.stringContaining('written out')]);
    // The Source editor's check names the properties in the manifest alone: markers are held to them all the same.
    const manifested = async (source: string) =>
      (await checkSvelteSource(source, { contract: { parts: contract.parts }, manifest: { properties: PROPERTIES } }))
        .filter((p) => p.severity === 'error')
        .map((p) => p.message);
    expect(await manifested(SOURCE)).toEqual([]);
    expect(await manifested(SOURCE.replace(`so_text?.('features.title', feature.id)`, `so_text?.('features.title')`))).toEqual([
      expect.stringContaining("item's ID")
    ]);
    expect(await manifested(mark(`data-so-text={so_text?.('featured.title', 'x')}`))).toEqual([
      expect.stringContaining('is an object, not a list')
    ]);
    // Without the component's properties, only how each marker is written is checked: a field with or without an item.
    expect(await errors(mark(`data-so-text={so_text?.('subtitle')}`), false)).toEqual([]);
    expect(await errors(mark(`data-so-text={so_text?.('extra.title')}`), false)).toEqual([]);
    expect(await errors(SOURCE.replace(`so_text?.('features.title', feature.id)`, `so_text?.('features.title', null)`), false)).toEqual([
      expect.stringContaining("item's ID")
    ]);
  });
});

// ---------------------------------------------------------------------------
// Typing over marked text, against a real project session behind a stand-in for the preload bridge
// ---------------------------------------------------------------------------

let session: ProjectSession;
const opening = 'opening#code-text';
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string; coalesceKey?: string } = {}) =>
      session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' }).then(refresh),
    undo: () => session.undo().then(refresh),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};

// The editor's store and actions are DOM code, outside this test project's types: loaded by a path the type checker
// does not follow, with just the shapes this test uses.
const load = (path: string) => import(/* @vite-ignore */ path);
let actions: {
  commitCodeText: (t: CodeTextTarget, text: string | RichText, snapshot?: ProjectSnapshot) => Promise<'restore' | void>;
  canInlineEditCode: (t: CodeTextTarget | null) => boolean;
  showsCodeText: (snapshot: ProjectSnapshot, t: CodeTextTarget, shown: string) => boolean;
  chromeCodeText: (
    texts: Array<{ ctx: string; node: string; items: string; bind: string; rich: boolean }>
  ) => { desc: Record<string, unknown>; code: CodeTextTarget } | null;
  holdTextHit: (desc: { ctx: string; node: string; items: string; bind?: string } | null) => void;
  heldCodeText: (ref: unknown) => { desc: Record<string, unknown>; code: CodeTextTarget } | null;
};
let setState: (p: Record<string, unknown>) => void;
let store: { showLayer: (ref: unknown) => void; getState: () => { showSelection: number } };

function refresh<T>(r: T): T {
  setState({
    snapshot: {
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir: 'project'
    } as unknown as ProjectSnapshot
  });
  return r;
}

describe('typing over a code component’s marked text', () => {
  const dirs: string[] = [];
  let owner: OwnerRef;
  let node: string;
  let ids: string[];
  beforeEach(async () => {
    vi.stubGlobal('window', { builder: bridge });
    actions = await load('../../src/renderer/src/lib/actions');
    store = await load('../../src/renderer/src/store');
    ({ setState } = store as unknown as { setState: typeof setState });
    const dir = mkdtempSync(join(tmpdir(), 'so-code-text-'));
    dirs.push(dir);
    const made = services();
    owner = made.owner;
    node = made.node;
    ids = made.ids;
    session = await ProjectSession.create(dir, made.s);
    setState({ toasts: [], selection: null, layerSet: null, pageId: session.state.site.homePageId, definitionMode: null, mode: 'edit' });
    refresh(null);
  });
  afterEach(async () => {
    await session.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
    vi.unstubAllGlobals();
  });

  const props = () => (session.state.pages[owner.id].nodes[node] as InstanceNode).props;
  const target = (bind: string) => codeTextTarget(session.state, { ctx: `page:${owner.id}`, node, bind })!;
  const entries = () => session.historyInfo().entries;

  it('sets the heading and one item’s title as the inspector does, each one step that Undo takes back', async () => {
    const before = entries().length;
    expect(actions.canInlineEditCode(target('heading'))).toBe(true);
    await actions.commitCodeText(target('heading'), 'What we offer');
    expect(props().heading).toBe('What we offer');
    expect(entries().at(-1)!.label).toBe('Edit Heading in Services on Home');

    await actions.commitCodeText(target(`features.title#${ids[1]}`), 'Making');
    expect(entries().at(-1)!.label).toBe('Edit Title of “Building” in Features (Services on Home)');
    const items = props().features as Array<Record<string, unknown>>;
    expect(items.map((it) => [it.id, it.title])).toEqual([
      [ids[0], 'Planning'],
      [ids[1], 'Making']
    ]);
    expect(items[1].count).toBe(2);
    expect(entries().length).toBe(before + 2);

    // One Undo takes back the title alone; the next one the heading.
    await bridge.project.undo();
    expect((props().features as Array<Record<string, unknown>>)[1].title).toBe('Building');
    expect(props().heading).toBe('What we offer');
    await bridge.project.undo();
    // Back to no value of its own: the placement shows the component's default again (#2831).
    expect(Object.hasOwn(props(), 'heading')).toBe(false);
    const def = session.state.components[(session.state.pages[owner.id].nodes[node] as InstanceNode).definitionId];
    expect(def.properties.heading.default).toBe('Our services');
  });

  it('sets one field of an object as the inspector does, keeping its other fields, one step that Undo takes back (#1776)', async () => {
    const before = entries().length;
    const was = props().featured;
    const t = target('featured.title');
    expect(actions.canInlineEditCode(t)).toBe(true);
    expect(await actions.commitCodeText(t, 'Planning first')).toBe('restore');
    await actions.commitCodeText(t, 'Design first');
    expect(props().featured).toEqual({ title: 'Design first', count: 3 });
    expect(entries().at(-1)!.label).toBe('Edit Featured card title in Services on Home');
    expect(entries().length).toBe(before + 1);
    await bridge.project.undo();
    expect(props().featured).toEqual(was);
  });

  it('stores rich text as blocks, and makes no edit when the text is left as it was', async () => {
    const before = entries().length;
    expect(await actions.commitCodeText(target('heading'), 'Our services')).toBe('restore');
    expect(await actions.commitCodeText(target('body'), PROPERTIES.body.default as RichText)).toBe('restore');
    expect(entries().length).toBe(before);
    const bold: RichText = [{ type: 'p', spans: [{ text: 'What we do ' }, { text: 'best', strong: true }, { text: '.' }] }];
    await actions.commitCodeText(target('body'), bold);
    expect(props().body).toEqual(bold);
    expect(entries().length).toBe(before + 1);
  });

  it('writes nothing to an item removed meanwhile, and tells text typed over something else', async () => {
    const t = target(`features.title#${ids[1]}`);
    const now = () => ({ state: session.state, revision: session.revision }) as unknown as ProjectSnapshot;
    expect(actions.showsCodeText(now(), t, 'Building')).toBe(true);
    expect(actions.showsCodeText(now(), t, 'Planning')).toBe(false);
    await bridge.project.apply(
      {
        operations: [
          { type: 'instance.setProp', owner, nodeId: node, prop: 'features', value: [{ id: ids[0], title: 'Planning', count: 1 }] }
        ]
      },
      { label: 'Remove item' }
    );
    expect(actions.canInlineEditCode(t)).toBe(false);
    const before = entries().length;
    expect(await actions.commitCodeText(t, 'Making')).toBe('restore');
    expect(entries().length).toBe(before);
    expect((props().features as unknown[]).length).toBe(1);
  });

  it('writes nothing to a list connected to a collection after the edit began', async () => {
    const t = target(`features.title#${ids[1]}`);
    const began = { state: session.state, revision: session.revision } as unknown as ProjectSnapshot;
    // Connected meanwhile (in another window, say): the list keeps its stored items but shows the collection's.
    const connected = structuredClone(session.state);
    (connected.pages[owner.id].nodes[node] as InstanceNode).listSources = { features: { collection: 'posts' } } as never;
    setState({
      snapshot: {
        state: connected,
        revision: session.revision + 1,
        history: session.historyInfo(),
        workspaceKey: opening,
        aiBusy: false,
        dir: 'project'
      } as unknown as ProjectSnapshot
    });
    const before = entries().length;
    expect(await actions.commitCodeText(t, 'Making', began)).toBe('restore');
    expect(entries().length).toBe(before);
  });

  it('begins Edit text from the chip and menu on the first marked text the project lets be typed over (#2263)', async () => {
    const { selectedTextsOf } = await load('../../src/renderer/src/lib/payload');
    const at = (bind: string, rich = false) => ({ ctx: `page:${owner.id}`, node, items: '', bind, rich });
    // As the page reports them for the selected section: malformed entries dropped.
    const texts = selectedTextsOf([
      at('heading'),
      { ctx: 'page:other', node: 'y', items: '', bind: 'heading', rich: false },
      { ctx: 'page:other', node: 'y', items: '', bind: 'heading' },
      { ...at('body'), rich: 'yes' },
      at('body', true),
      'junk'
    ]);
    expect(texts).toEqual([at('heading'), { ctx: 'page:other', node: 'y', items: '', bind: 'heading', rich: false }, at('body', true)]);
    expect(selectedTextsOf(undefined)).toEqual([]);

    // The section's heading, first on the page, as a double-click on it would edit it.
    expect(actions.chromeCodeText(texts)).toEqual({
      desc: { ctx: `page:${owner.id}`, node, items: '', bind: 'heading' },
      code: target('heading')
    });
    // Text that names nothing the component declares, or that the page shows as another kind of text, is passed over.
    expect(actions.chromeCodeText([at('nothing'), at('heading', true), at(`features.title#${ids[1]}`)])?.code).toEqual(
      target(`features.title#${ids[1]}`)
    );
    expect(actions.chromeCodeText([at('size'), at('body')])).toBeNull();
    // Nor is one begun while a component is edited everywhere, where a double-click types over none either.
    setState({ definitionMode: { definitionId: 'x' } });
    expect(actions.chromeCodeText(texts)).toBeNull();
  });

  it('begins Edit text on the words a press landed on as it selected the section, not its heading (#6360)', () => {
    const section = { owner, instancePath: [], nodeId: node };
    const pressed = (id: string) => ({ ctx: `page:${owner.id}`, node, items: '', bind: `features.title#${id}` });
    const later = { desc: pressed(ids[1]), code: target(`features.title#${ids[1]}`) };
    // A press on a later card's title selects the whole section: Edit text begins on that title.
    setState({ selection: section });
    actions.holdTextHit(pressed(ids[1]));
    expect(actions.heldCodeText(section)).toEqual(later);
    // Only for the selection the press made.
    expect(actions.heldCodeText({ ...section, nodeId: 'other' })).toBeNull();
    // The card moved to the front of the list is still the card pressed.
    const reordered = structuredClone(session.state);
    (reordered.pages[owner.id].nodes[node] as InstanceNode).props.features = [
      ...((reordered.pages[owner.id].nodes[node] as InstanceNode).props.features as unknown[])
    ].reverse() as never;
    setState({
      snapshot: {
        state: reordered,
        revision: session.revision + 1,
        history: session.historyInfo(),
        workspaceKey: opening,
        aiBusy: false,
        dir: 'project'
      } as unknown as ProjectSnapshot
    });
    expect(actions.heldCodeText(section)).toEqual(later);
    // A card no longer there leaves the section's own first text to Edit text.
    const removed = structuredClone(session.state);
    (removed.pages[owner.id].nodes[node] as InstanceNode).props.features = [
      ((removed.pages[owner.id].nodes[node] as InstanceNode).props.features as unknown[])[0]
    ] as never;
    setState({
      snapshot: {
        state: removed,
        revision: session.revision + 2,
        history: session.historyInfo(),
        workspaceKey: opening,
        aiBusy: false,
        dir: 'project'
      } as unknown as ProjectSnapshot
    });
    expect(actions.heldCodeText(section)).toBeNull();
    refresh(null);
    expect(actions.heldCodeText(section)).toEqual(later);
    // Another selection lets the press go: the section selected again (from Layers, say) begins on its heading (#4948).
    setState({ selection: { ...section, nodeId: 'other' } });
    setState({ selection: section });
    expect(actions.heldCodeText(section)).toBeNull();
    // As does the same section picked again in Layers, with no other selection between.
    actions.holdTextHit(pressed(ids[1]));
    expect(actions.heldCodeText(section)).toEqual(later);
    // Shown again where it is, as another preview width does, it is still the press's selection.
    setState({ showSelection: store.getState().showSelection + 1 });
    expect(actions.heldCodeText(section)).toEqual(later);
    store.showLayer({ ...section });
    expect(actions.heldCodeText(section)).toBeNull();
    // Words of a placement in the selected one's slot are not the selection's own.
    const outer = { ...section, nodeId: 'other' };
    setState({ selection: outer });
    actions.holdTextHit(pressed(ids[1]));
    expect(actions.heldCodeText(outer)).toBeNull();
    // Those of the placement one of its own parts is selected in are.
    const part = { owner, instancePath: [node], nodeId: 'card', partId: 'card' };
    setState({ selection: part });
    actions.holdTextHit(pressed(ids[1]));
    expect(actions.heldCodeText(part)).toEqual(later);
    setState({ selection: section });
    // So does a press that lands on no marked text.
    actions.holdTextHit(pressed(ids[0]));
    expect(actions.heldCodeText(section)?.code).toEqual(target(`features.title#${ids[0]}`));
    actions.holdTextHit(null);
    expect(actions.heldCodeText(section)).toBeNull();
    // Nor while a component is edited everywhere.
    actions.holdTextHit(pressed(ids[0]));
    setState({ definitionMode: { definitionId: 'x' } });
    expect(actions.heldCodeText(section)).toBeNull();
  });
});
