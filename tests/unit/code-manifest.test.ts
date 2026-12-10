/**
 * A code component's code is held to its manifest (#1080): every declared property is taken from $props(), every prop
 * it takes is declared (or is one the editor passes), and a default written in the code is the manifest's. Errors for
 * the assistant's code, an installed pack's and the pack build; warnings in the code editor and for a user's save.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, PropSchema } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes } from '@catalogue/index';
import { checkSvelteSource, codeManifestProblems, codePropsTaken, packManifestProblems, type CodeManifest } from '../../src/main/codecheck';
import {
  codePropsSync,
  declareFromCode,
  propertiesFromRows,
  rowsFromProperties,
  starterUntouched
} from '../../src/renderer/src/lib/prop-schema';
import { CODE_STARTER_PROPERTIES } from '@shared/code-starter';
import { ProjectSession } from '../../src/main/project/session';

const props = (properties: Record<string, PropSchema>, variantAxes?: ComponentDefinition['variantAxes']): CodeManifest => ({
  properties,
  ...(variantAxes ? { variantAxes } : {})
});
const str = (label: string, d = ''): PropSchema => ({ type: 'string', label, default: d });
const TITLE = props({ title: str('Title', 'Hi') });
const messages = async (source: string, manifest: CodeManifest, strict = true) =>
  (await codeManifestProblems(source, manifest, strict))!.map((p) => `${p.severity}: ${p.message}`);

describe('checking a code component against its manifest', () => {
  it('passes code that takes exactly its properties, with their defaults or none', async () => {
    expect(await messages(`<script>\n\tlet { title = 'Hi' } = $props();\n</script>\n<p>{title}</p>\n`, TITLE)).toEqual([]);
    expect(await messages(`<script>\n\tlet { title } = $props();\n</script>\n<p>{title}</p>\n`, TITLE)).toEqual([]);
  });

  it('reports a declared property the code never takes', async () => {
    const source = `<script>\n\tlet { title } = $props();\n</script>\n<p>{title}</p>\n`;
    const found = await messages(source, props({ title: str('Title'), lead: str('Supporting text') }));
    expect(found).toEqual([
      'error: The “Supporting text” property arrives in lead, which the code never takes from $props(): take it (let { lead } = $props()), or remove the property, as what placements set there will not show.'
    ]);
    // In the code editor it only warns.
    expect(await messages(source, props({ title: str('Title'), lead: str('Supporting text') }), false)).toEqual([
      found[0].replace(/^error/, 'warning')
    ]);
  });

  it('reports a prop the code takes that no property declares, on its line, apart from the editor’s own', async () => {
    const source = `<script>\n\tlet {\n\t\ttitle,\n\t\tsubtitle = '',\n\t\tclass: className = '',\n\t\tso_o,\n\t\tso_id,\n\t\tso_text,\n\t\tchildren,\n\t\tslot_content,\n\t\tpalette = 'light'\n\t} = $props();\n</script>\n<p id={so_id} class={[className, so_o?.root, palette]}>{title}{subtitle}{@render slot_content?.()}{@render children?.()}</p>\n`;
    const tone = {
      tone: { label: 'Tone', prop: 'palette', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } }
    };
    const found = await codeManifestProblems(source, props({ title: str('Title') }, tone), true);
    expect(found).toEqual([
      {
        severity: 'error',
        message:
          "The code takes subtitle from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it.",
        line: 4
      }
    ]);
    // Without the axis that names it, palette is a prop nothing passes too.
    expect((await messages(source, props({ title: str('Title') }))).filter((m) => m.includes('palette'))).toHaveLength(1);
  });

  it('counts a prop destructured under a rename by the name it arrives in, and its default', async () => {
    const renamed = `<script>\n\tlet { title: heading = 'Hi' } = $props();\n</script>\n<h2>{heading}</h2>\n`;
    expect(await messages(renamed, TITLE)).toEqual([]);
    // The local's name is no property: heading is not taken, title is.
    expect(await messages(renamed, props({ heading: str('Heading', 'Hi') }))).toEqual([
      'error: The “Heading” property arrives in heading, which the code never takes from $props(): take it (let { heading } = $props()), or remove the property, as what placements set there will not show.',
      "error: The code takes title from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    expect(await messages(renamed.replace("= 'Hi'", "= 'Hello'"), TITLE)).toEqual([
      'error: The code\'s default for title ("Hello") is not the “Title” property\'s default ("Hi"): write the manifest\'s default, or none.'
    ]);
  });

  it('reads the rest of the props by name, and only warns about what a rest it hands on may carry', async () => {
    const manifest = props({ title: str('Title'), lead: str('Supporting text') });
    // Read by name from the rest: lead is taken, and extra is a prop no property declares.
    const read = `<script>\n\tlet { title, ...rest } = $props();\n</script>\n<p>{title} {rest.lead} {rest.extra}</p>\n`;
    expect(await messages(read, manifest)).toEqual([
      "error: The code takes extra from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    // Spread onto an element, the rest may carry lead there, which the check cannot see: a warning, even for the assistant.
    const spread = `<script>\n\tlet { title, ...rest } = $props();\n</script>\n<p {...rest}>{title}</p>\n`;
    expect(await messages(spread, manifest)).toEqual([
      'warning: The “Supporting text” property arrives in lead, which the code does not take from $props() by name: take it (let { lead } = $props()) so the check can see the code reads it.'
    ]);
    // So does the whole props object taken as one, read by name.
    expect(await messages(`<script>\n\tlet p = $props();\n</script>\n<p>{p.title}{p['lead']}</p>\n`, manifest)).toEqual([]);
  });

  it('compares a default written as a literal with the one the code is given, and skips one the code works out', async () => {
    const manifest = props({
      count: { type: 'number', label: 'Count', default: 3 },
      open: { type: 'boolean', label: 'Open', default: false },
      size: {
        type: 'enum',
        label: 'Size',
        default: 'md',
        options: [
          { value: 'md', label: 'Medium' },
          { value: 'lg', label: 'Large' }
        ]
      },
      body: { type: 'richtext', label: 'Body', default: [{ type: 'p', spans: [{ text: 'First paragraph' }] }] },
      table: { type: 'table', label: 'Table', default: { columns: [{ id: 'col_a', label: 'A' }], rows: [] } }
    });
    const take = (defaults: string) => `<script>\n\tlet { ${defaults} } = $props();\n</script>\n<p>{count}{open}{size}{body}{table}</p>\n`;
    expect(
      await messages(
        take(
          `count = 3, open = false, size = 'md', body = ['First paragraph'], table = { rows: [], columns: [{ label: 'A', id: 'col_a' }] }`
        ),
        manifest
      )
    ).toEqual([]);
    // Worked out, or explicitly undefined, a default says nothing against the manifest's.
    expect(await messages(take(`count = 1 + 2, open = undefined, size, body = [...[]], table`), manifest)).toEqual([]);
    // Null is a default like any other: an unplaced component would show nothing where the manifest says md.
    expect(await messages(take(`count, open, size = null, body, table`), manifest)).toEqual([
      "error: The code's default for size (null) is not the “Size” property's default (\"md\"): write the manifest's default, or none."
    ]);
    const off = await messages(take(`count = -3, open = true, size = 'lg', body = [], table = { columns: [], rows: [] }`), manifest);
    expect(off.map((m) => /default for (\w+)/.exec(m)?.[1])).toEqual(['count', 'open', 'size', 'body', 'table']);
    expect(off[0]).toBe(
      "error: The code's default for count (-3) is not the “Count” property's default (3): write the manifest's default, or none."
    );
  });

  it('compares an object’s and a list’s defaults field by field, and skips what the site gives them', async () => {
    const manifest = props({
      cta: {
        type: 'object',
        label: 'Button',
        fields: { label: str('Label', 'Go'), note: str('Note', 'Soon') },
        default: { label: 'Start' }
      },
      rows: {
        type: 'list',
        label: 'Rows',
        itemLabel: 'Row',
        fields: { name: str('Name', 'Untitled') },
        default: [{ id: 'r1', name: 'One' }, { id: 'r2' }]
      },
      links: {
        type: 'list',
        label: 'Links',
        itemLabel: 'Link',
        fields: { to: { type: 'link', label: 'Link', default: { kind: 'external', url: 'https://example.com' } } },
        default: [{ id: 'l1' }]
      }
    } as unknown as Record<string, PropSchema>);
    const take = (defaults: string) => `<script>\n\tlet { ${defaults} } = $props();\n</script>\n<p>{cta}{rows}{links}</p>\n`;
    expect(
      await messages(
        take(`cta = { label: 'Start', note: 'Soon' }, rows = [{ id: 'r1', name: 'One' }, { id: 'r2', name: 'Untitled' }], links = []`),
        manifest
      )
    ).toEqual([]);
    const off = await messages(take(`cta = { label: 'Wrong', note: 'Soon' }, rows = [], links`), manifest);
    expect(off.map((m) => /default for (\w+)/.exec(m)?.[1])).toEqual(['cta', 'rows']);
  });

  it('takes null as a Shopify property’s default, and nothing else (#3220)', async () => {
    const manifest = props({ product: { type: 'shopify', label: 'Product', bindingKind: 'product', default: null } });
    const code = (written: string) => `<script>let { product = ${written} } = $props();</script><p>{product?.handle}</p>`;
    expect(await messages(code('null'), manifest)).toEqual([]);
    expect(await messages(code("'candle'"), manifest)).toEqual([
      expect.stringMatching(/The code's default for product \("candle"\) is not the “Product” property's default \(null\)/)
    ]);
  });

  it('says nothing of a default the draft manifest leaves out, rather than failing', async () => {
    const draft = props({
      enabled: { type: 'boolean', label: 'On' } as unknown as PropSchema,
      count: { type: 'number', label: 'Count' } as unknown as PropSchema
    });
    expect(
      await messages(`<script>\n\tlet { enabled = false, count = 1 } = $props();\n</script>\n<p>{enabled}{count}</p>\n`, draft)
    ).toEqual([]);
    // A manifest that is not one at all holds the code to nothing it can read.
    expect(
      await messages(`<script>\n\tlet { title } = $props();\n</script>\n<p>{title}</p>\n`, {
        properties: { title: 'x', lead: null }
      } as unknown as CodeManifest)
    ).toEqual([
      "error: The code takes title from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
  });

  it('holds a design’s edited file to the keys the design’s file took its properties by, and nothing more', async () => {
    // A property named class arrives in prop_class, as the design's file was given it; variant and so_appear are its own.
    const manifest: CodeManifest = { ...props({ class: str('Class name'), title: str('Title', 'Hi') }), designFile: true };
    const file = `<script>\n\tlet { prop_class, title = 'Other', variant, so_appear, class: className } = $props();\n</script>\n<p class={[className, variant, so_appear]}>{prop_class}{title}</p>\n`;
    expect(await messages(file, manifest)).toEqual([]);
    expect(await messages(file.replace('prop_class, ', ''), manifest)).toEqual([
      'error: The “Class name” property arrives in prop_class, which the code never takes from $props(): take it (let { prop_class } = $props()), or remove the property, as what placements set there will not show.'
    ]);
    // Ordinary code is never given the entrance a design's file takes, nor its place in a staggered list.
    expect(await messages(`<script>\n\tlet { so_appear } = $props();\n</script>\n<p>{so_appear}</p>\n`, props({}))).toEqual([
      "error: The code takes so_appear from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    expect(
      await messages(`<script>\n\tlet { so_stagger } = $props();\n</script>\n<p data-appear-stagger={so_stagger}></p>\n`, props({}))
    ).toEqual([
      "error: The code takes so_stagger from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    // Its place in a list only with its entrance, and its entrance only while it gives so_appear nothing of its own.
    expect(
      await messages(
        `<script>\n\tlet { so_appear, so_stagger } = $props();\n</script>\n<p data-appear-stagger={so_stagger}>{so_appear}</p>\n`,
        props({})
      )
    ).toHaveLength(2);
    expect(
      await messages(`<script>\n\tlet { so_appear = 'fade' } = $props();\n</script>\n<p data-appear={so_appear}></p>\n`, props({}))
    ).toEqual([
      "error: The code takes so_appear from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    // Code that places them on its markup, as the theme's sections do, is given both (#1790).
    expect(
      await messages(
        `<script>\n\tlet { so_appear = undefined, so_stagger = undefined } = $props();\n</script>\n<section data-appear={so_appear} data-appear-stagger={so_stagger}></section>\n`,
        props({})
      )
    ).toEqual([]);
    // Its lift direction and wait too, each only beside its entrance (#3509).
    expect(
      await messages(
        `<script>\n\tlet { so_appear = undefined, so_appear_from = undefined, so_appear_delay = undefined } = $props();\n</script>\n<section data-appear={so_appear} data-appear-from={so_appear_from} data-appear-delay={so_appear_delay}></section>\n`,
        props({})
      )
    ).toEqual([]);
    expect(
      await messages(`<script>\n\tlet { so_appear_delay } = $props();\n</script>\n<p data-appear-delay={so_appear_delay}></p>\n`, props({}))
    ).toEqual([
      "error: The code takes so_appear_delay from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
    // On another element than the one that comes in, the observer never reads it: neither is given.
    expect(
      await messages(
        `<script>\n\tlet { so_appear = undefined, so_appear_from = undefined } = $props();\n</script>\n<section data-appear={so_appear}><div data-appear-from={so_appear_from}></div></section>\n`,
        props({})
      )
    ).toEqual([
      "error: The code takes so_appear_from from $props(), which is not one of the component's properties: declare it, or stop reading it, as no placement can set it."
    ]);
  });

  it('runs in the full check with the manifest given, at the policy’s severity', async () => {
    const source = `<script>\n\tlet { title = 'Hello', extra } = $props();\n</script>\n<p>{title}{extra}</p>\n`;
    const strict = (await checkSvelteSource(source, { strict: true, manifest: TITLE })).filter((p) =>
      /default for title|takes extra/.test(p.message)
    );
    expect(strict.map((p) => p.severity)).toEqual(['error', 'error']);
    const lenient = (await checkSvelteSource(source, { manifest: TITLE })).filter((p) => /default for title|takes extra/.test(p.message));
    expect(lenient.map((p) => p.severity)).toEqual(['warning', 'warning']);
    // Without a manifest nothing is said about properties.
    expect((await checkSvelteSource(source, { strict: true })).filter((p) => /default for title|takes extra/.test(p.message))).toEqual([]);
  });

  it('passes every code component of every theme release the app ships', async () => {
    let checked = 0;
    for (const pack of listThemes()) {
      checked += pack.components.filter((c) => c.kind === 'code').length;
      expect(await packManifestProblems(pack.components), pack.id).toEqual([]);
    }
    expect(checked).toBeGreaterThan(0);
    // A pack whose code takes a prop its manifest lacks is named, with the problem.
    const table = getTheme('foundation').components.find((c) => c.componentId === 'data.table')!;
    const { caption: _caption, ...rest } = table.properties;
    expect(await packManifestProblems([{ ...table, properties: rest }])).toEqual([
      expect.stringMatching(/^Component data\.table: line \d+: The code takes caption from \$props\(\)/)
    ]);
    // A part declares only a list its code gives it each item's class in (#1967); one declaring none styles every item.
    const gallery = getTheme('foundation').components.find((c) => c.componentId === 'media.gallery')!;
    const { list: _list, ...image } = gallery.parts.image;
    expect(await packManifestProblems([{ ...gallery, parts: { ...gallery.parts, image } }])).toEqual([]);
    const caption = { ...gallery.parts.caption, list: 'images' };
    expect(await packManifestProblems([{ ...gallery, parts: { ...gallery.parts, caption } }])).toEqual([
      expect.stringContaining('part "caption" declares list "images", but its code gives it no item\'s class inside that list.')
    ]);
    const elsewhere = { ...gallery.parts.image, list: 'slides' };
    expect(await packManifestProblems([{ ...gallery, parts: { ...gallery.parts, image: elsewhere } }])).toEqual([
      expect.stringContaining('part "image" declares list "slides", but its code gives it item classes inside the "images" list.')
    ]);
  });
});

describe('saving a code component holds its code to its manifest', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const SOURCE = `<script>\n\tlet { title = 'Hi', subtitle = '', class: className = '' } = $props();\n</script>\n\n<p class={className}>{title} {subtitle}</p>\n`;

  it('refuses the assistant’s code that takes a prop no property declares, and saves the user’s with a warning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-code-manifest-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Code manifest', false));
    try {
      const create = { type: 'component.createCode' as const, name: 'Titled', source: SOURCE, properties: { title: str('Title', 'Hi') } };
      const revision = session.revision;
      const ai = await session.apply({ operations: [create] }, { label: 'Create', source: 'ai', codeAllowed: true });
      expect(ai.ok).toBe(false);
      expect(ai.error?.message).toContain('The code takes subtitle from $props()');
      expect(session.revision).toBe(revision);
      // The user's own code is saved: the code editor showed the same finding as a warning.
      const user = await session.apply({ operations: [create] }, { label: 'Create', source: 'user', codeAllowed: true });
      expect(user.ok).toBe(true);
      const defId = Object.values(session.state.components).find((d) => d.name === 'Titled')!.id;
      // A manifest-only change by the assistant to unchanged code is checked too: a property the code never takes.
      const added = await session.apply(
        {
          operations: [
            { type: 'component.setPropSchema', definitionId: defId, prop: 'lead', schema: { type: 'string', label: 'Lead', default: '' } }
          ]
        },
        { label: 'Edit', source: 'ai', codeAllowed: true }
      );
      expect(added.ok).toBe(false);
      expect(added.error?.message).toContain('The “Lead” property arrives in lead, which the code never takes');
      expect(Object.keys(session.state.components[defId].properties)).toEqual(['title']);
      // Declaring what the code takes is saved.
      const declared = await session.apply(
        {
          operations: [
            {
              type: 'component.setPropSchema',
              definitionId: defId,
              prop: 'subtitle',
              schema: { type: 'string', label: 'Subtitle', default: '' }
            }
          ]
        },
        { label: 'Edit', source: 'ai', codeAllowed: true }
      );
      expect(declared.ok).toBe(true);
    } finally {
      await session.close();
    }
  });
});

describe('declaring a code component’s properties from its code (#1527)', () => {
  /** Where `text` first stands in `source`, as start and end offsets. */
  const span = (source: string, text: string) => [source.indexOf(text), source.indexOf(text) + text.length];
  const PRICING = `<script>\n\tlet { heading = 'Simple pricing', monthly = 29, discount = 20, class: className = '', so_o } = $props();\n</script>\n<section class={className}><h2 class={so_o?.heading} data-so-part="heading">{heading}</h2><p>{monthly} less {discount}%</p></section>\n`;

  it('lists the props the code takes, with literal defaults, leaving out the editor’s own', async () => {
    const taken = await codePropsTaken(PRICING);
    expect(taken).toEqual({
      props: [
        { name: 'heading', default: { value: 'Simple pricing', at: span(PRICING, "'Simple pricing'") } },
        { name: 'monthly', default: { value: 29, at: span(PRICING, '29') } },
        { name: 'discount', default: { value: 20, at: span(PRICING, '20') } }
      ],
      handed: false,
      axes: [],
      pattern: {
        at: span(PRICING, PRICING.slice(PRICING.indexOf('{ heading'), PRICING.indexOf(' = $props'))),
        last: PRICING.indexOf(' } = $props'),
        names: expect.arrayContaining(['heading', 'monthly', 'discount', 'className', 'so_o'])
      }
    });
  });

  it('reads a bindable default, flags one the code works out, and adds reads of the whole props', async () => {
    const source = `<script>\n\tlet { open = $bindable(false), total = price * 2, when = format(1), 'hero': title = 'Hi', slot_aside, plain, ...rest } = $props();\n\tconst price = 3;\n\tconst format = (n) => n;\n</script>\n<p>{open}{total}{when}{title}{plain}{rest.extra}{rest.so_o}</p>\n`;
    // Where each default written as one plain literal stands in the code (#3152): a bindable one's inside $bindable().
    expect((await codePropsTaken(source))!.props).toEqual([
      { name: 'open', default: { value: false, at: span(source, 'false') } },
      { name: 'total', computed: true },
      { name: 'when', computed: true },
      { name: 'hero', default: { value: 'Hi', at: span(source, "'Hi'") } },
      { name: 'plain' },
      { name: 'extra' }
    ]);
    // A list or object written out has a value but no place to write a property's default over.
    const written = `<script>\n\tlet { tiers = [1], meta = { a: 1 }, n = -2, t = \`T\` } = $props();\n</script>\n<p>{tiers}{meta}{n}{t}</p>\n`;
    expect((await codePropsTaken(written))!.props.map((p) => p.default)).toEqual([
      { value: [1] },
      { value: { a: 1 } },
      { value: -2, at: span(written, '-2') },
      { value: 'T', at: span(written, '`T`') }
    ]);
    const whole = `<script>\n\tlet props = $props();\n</script>\n<p>{props.title}{props.tone}</p>\n`;
    const axes = {
      tone: { label: 'Tone', prop: 'tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } }
    } as unknown as ComponentDefinition['variantAxes'];
    expect(await codePropsTaken(whole, { variantAxes: axes })).toEqual({ props: [{ name: 'title' }], handed: false, axes: ['tone'] });
  });

  it('leaves out the axes’ props, says when the props are handed on, and says nothing of code it cannot read', async () => {
    const axes = {
      tone: { label: 'Tone', prop: 'tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } }
    } as unknown as ComponentDefinition['variantAxes'];
    const taken = await codePropsTaken(
      `<script>\n\tlet { tone, title, ...rest } = $props();\n</script>\n<p {...rest}>{tone}{title}</p>\n`,
      { variantAxes: axes }
    );
    expect(taken).toMatchObject({ props: [{ name: 'title' }], handed: true, axes: ['tone'] });
    expect(await codePropsTaken('<script>let {')).toBeNull();
    expect(await codePropsTaken(PRICING, { designFile: true })).toBeNull();
  });

  it('says where props can be written into the code: its one destructured $props(), untyped (#5239)', async () => {
    const source = `<script>\n\timport x from './x';\n\tlet { title = 'Hi', ...rest } = $props();\n\tconst lead = 1;\n</script>\n{#snippet row()}{/snippet}\n<p {...rest}>{title}{lead}{x}</p>\n`;
    const pattern = (await codePropsTaken(source))!.pattern!;
    expect(source.slice(...pattern.at)).toBe(`{ title = 'Hi', ...rest }`);
    expect(source.slice(pattern.at[0], pattern.last)).toBe(`{ title = 'Hi'`);
    expect(source.slice(pattern.rest)).toMatch(/^\.\.\.rest }/);
    expect(new Set(pattern.names)).toEqual(new Set(['x', 'title', 'rest', 'lead', 'row', '$props', 'props']));
    // None where the props are taken twice, whole, or with a type written on them.
    for (const script of [
      `<script>\n\tlet { a } = $props();\n\tlet { b } = $props();\n</script>\n{a}{b}\n`,
      `<script>\n\tlet props = $props();\n</script>\n{props.a}\n`,
      `<script lang="ts">\n\tlet { a }: { a: string } = $props();\n</script>\n{a}\n`
    ])
      expect((await codePropsTaken(script))!.pattern).toBeUndefined();
  });

  it('turns the starter’s properties into the pasted code’s, which then passes the check with no warnings', async () => {
    const starter = rowsFromProperties(structuredClone(CODE_STARTER_PROPERTIES) as Record<string, unknown>, false);
    const taken = (await codePropsTaken(PRICING))!;
    const sync = codePropsSync(starter, taken);
    expect(sync.add.map((a) => a.schema)).toEqual([
      { type: 'number', label: 'Monthly', default: 29 },
      { type: 'number', label: 'Discount', default: 20 }
    ]);
    expect(sync.defaults).toEqual([{ name: 'heading', was: 'Hello', value: 'Simple pricing', at: span(PRICING, "'Simple pricing'") }]);
    expect(sync.unread).toEqual(['text']);
    const drop = starter.filter((r) => sync.unread.includes(r.name) && starterUntouched(r));
    expect(drop.map((r) => r.name)).toEqual(['text']);
    const properties = propertiesFromRows(
      declareFromCode(
        starter,
        sync,
        drop.map((r) => r.key)
      )
    ) as Record<string, PropSchema>;
    expect(Object.keys(properties)).toEqual(['heading', 'monthly', 'discount']);
    expect(await codeManifestProblems(PRICING, props(properties), false)).toEqual([]);
    // Once declared, there is nothing left to declare.
    expect(codePropsSync(rowsFromProperties(properties), taken)).toEqual({
      add: [],
      defaults: [],
      manual: [],
      invalid: [],
      unread: [],
      ambiguous: false
    });
  });
});
