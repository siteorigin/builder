/**
 * The copy a live session's Copy Editor may change on a bundled theme's sections (#1344, #3805) is the copy each
 * section's manifest declares (`copyFields`), and it must be copy in the committed release's own markup: each
 * declared property, or field of a list's items (#2191), is shown only as words, rich text or a picture, and otherwise
 * only tested for being set (fixtures/svelte-copy-uses.ts), but for the few uses REVIEWED names in Foundation's
 * releases, each read by someone and found to be copy all the same. A release that starts using one some other way
 * fails here, and so does one that shows copy its declarations leave out, so a refreshed release's copy is a decision
 * someone makes. Foundation's releases declare exactly what the Builder listed by hand before (fixtures/foundation-copy.ts).
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, PropSchema } from '@shared/types';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import { foundationAs } from './fixtures/packs';
import { compile, parse } from 'svelte/compiler';
import {
  bundledClippedPictures,
  bundledPaint,
  bundledRendering,
  definitionKeepsOrder,
  unmarkedSource,
  SHIPPED_ONCE_SLOTS,
  rendersAsShipped,
  shippedHashes,
  shippedOnceSlots
} from '@engine/shipped-copy';
import { FOUNDATION_COPY } from './fixtures/foundation-copy';
import { copyFieldProblem } from '@shared/copy-fields';
import { copyUses, keepsEveryCharacter, type CopyUse } from './fixtures/svelte-copy-uses';

/** Foundation's releases, whose reviewed uses (REVIEWED) were read in their own markup. */
const PACKS = ['foundation', 'foundation-alt'];
/** Every theme the app bundles, whose sections' declared copy a Copy Editor may change. */
const BUNDLED = listThemes()
  .filter((t) => t.source === 'bundled')
  .map((t) => t.id);
/** The use that shows a property of each type. */
const SHOWN: Partial<Record<PropSchema['type'], CopyUse>> = { string: 'text', richtext: 'rich', image: 'image' };

const pack = (id: string) => {
  const theme = findTheme(id);
  if (!theme) throw new Error(`${id} is not registered.`);
  return theme;
};

/**
 * Uses of copy the check refuses that someone has read in both of Foundation's releases and found to be copy all the
 * same, by section and property, for those releases only: every one, exactly as the check words it, line and all. A release that uses one differently,
 * or anywhere else, no longer matches, and fails until someone reads it again.
 */
const REVIEWED: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'tabs.showcase': {
    // The tab list's accessible name is the heading's words, or "Tabs" without one, which a copy editor never makes.
    heading: ['“heading” at line 56 is used in a ConditionalExpression inside a ExpressionTag.'],
    // `label()` gives the label, or "Tab n" without one: the words of the tab, and its panel's name for reviews.
    'tabs.label': [
      ...Array<string>(4).fill('“tabs.label” at line 40 is read by label().'),
      '“tabs.label” at line 70 is inside <SoLink>, which has role.',
      '“tabs.label” at line 83 is the data-tab-label attribute of <div>.'
    ],
    // A tab's panel has an ID its tab names it by (`aria-controls`), and its content does not name anything.
    'tabs.heading': ['“tabs.heading” at line 86 is inside <div>, which has an ID.'],
    'tabs.copy': ['“tabs.copy” at line 87 is inside <div>, which has an ID.'],
    'tabs.actionLabel': ['“tabs.actionLabel” at line 89 is inside <div>, which has an ID.'],
    // Whether the panel has a picture also chooses its class, which rewording never changes.
    'tabs.image': [
      '“tabs.image” at line 78 is tested for being set where more than the test may run again.',
      '“tabs.image” at line 94 is inside <div>, which has an ID.'
    ]
  },
  'contact.form': {
    // The form is named by the heading's ID (`aria-labelledby`): rewording the heading renames the form, nothing more.
    heading: [1, 3, 4, 5, 6, 2].map((level, i) => `“heading” at line ${511 + i} is inside <h${level}>, which has an ID.`)
  },
  'blog.posts': {
    // The Read more cue is the same words under every entry, hidden from screen readers: rewording it changes only them.
    readMoreLabel: ['“readMoreLabel” at line 115 is inside EachBlock.']
  },
  'content.steps-media': {
    // A step's title is the words of the button that opens it, which acts by the step's ID, shown as written, with
    // "Step 2" in its place only while it is empty.
    'steps.title': ['“steps.title” at line 93 is the words of IfBlock.'],
    // Its details and picture have IDs its button names them by (`aria-controls`); neither names anything. The picture
    // shows twice: after its words on a phone, and on the stage from tablet up.
    'steps.description': ['“steps.description” at line 99 is inside <div>, which has an ID.'],
    'steps.image': [
      '“steps.image” at line 102 is inside <div>, which has an ID.',
      '“steps.image” at line 111 is inside <figure>, which has an ID.'
    ]
  },
  'shell.footer': {
    // The links are sorted into the columns their `column` names (#3274), each shown by its label as it is: rewording a
    // link never moves it to another column.
    'links.label': [
      '“links” at line 57 is used in a CallExpression, not only repeated.',
      '“links” at line 57 is used in a ConditionalExpression, not only repeated.'
    ]
  },
  'pricing.menu': {
    // The items are grouped by the category each names (#2283), each shown by its own words: its name, price and
    // description are only tested for being set, so rewording one never moves an item to another category.
    'items.name': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ],
    'items.price': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ],
    'items.description': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ]
  },
  'content.schedule': {
    // The items run under the day each names (#4206), each shown by its own words: its time, title, details and place
    // are only tested for being set, so rewording one never moves an item to another day.
    'items.time': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ],
    'items.title': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ],
    'items.details': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ],
    'items.place': [
      '“items” at line 41 is used in a CallExpression, not only repeated.',
      '“items” at line 41 is used in a ConditionalExpression, not only repeated.'
    ]
  },
  'features.grid': {
    // `wide()` reads only the picture's width and height, to choose whether it runs across the card or stands as a
    // mark: its class and `sizes`, which follow the picture a copy editor chooses and never change its words (#3284).
    'items.image': ['“items.image” at line 66 is used in a CallExpression inside a IfBlock.']
  },
  'contact.details': {
    // `value()` shows a value that is one email address as the parts emailParts() cuts it into, with a place to break
    // between each and nothing added: the same words, trimmed. Any other value it shows as it is.
    'items.value': ['“items.value” at line 67 is used in a CallExpression inside a VariableDeclarator in value() at line 41.']
  }
};
/** The helpers a reviewed use reads its field through, by section, exactly as they were read. */
const REVIEWED_HELPERS: Readonly<Record<string, readonly string[]>> = {
  'features.grid': [
    'const wide = (image) => Number(image?.width) >= Number(image?.height) * 1.3 && Number(image?.width) <= Number(image?.height) * 2.5;'
  ],
  'pricing.menu': [
    "const words = (value) => (value && (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '');",
    'if (!has(item?.name) && !has(item?.price) && !has(item?.description) && !has(badges(item?.tags))) continue;',
    'const label = words(item.category);',
    'const key = label.toLowerCase();',
    'let group = key ? named.find((g) => g.key === key) : plain;'
  ],
  'content.schedule': [
    "const words = (value) => (value && (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '');",
    'if (!has(words(item?.time)) && !has(words(item?.title)) && !has(words(item?.details)) && !has(words(item?.place))) continue;',
    'const label = words(item.day);',
    'const last = runs.at(-1);',
    'if (last && last.key === label.toLowerCase()) last.items.push(item);',
    'else runs.push({ id: item.id, key: label.toLowerCase(), label, items: [item] });'
  ],
  'tabs.showcase': ['const label = (tab, i) => (has(tab.label) ? tab.label : `Tab ${i + 1}`);'],
  'contact.details': [
    'function emailParts(value) {',
    "const address = typeof value === 'string' ? value.trim() : '';",
    'if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@.]+$/.test(address)) return null;',
    "const at = address.indexOf('@') + 1;",
    'return [address.slice(0, at), ...address.slice(at).split(/(?=\\.)/)];',
    '{#snippet value(copy)}{@const parts = emailParts(copy)}{#if parts}{#each parts as part, i (i)}{#if i}<wbr />{/if}{part}{/each}{:else}{copy}{/if}{/snippet}'
  ]
};
const reviewed = (def: ComponentDefinition, prop: string): readonly string[] =>
  PACKS.includes(def.provenance?.pack ?? '') && Object.hasOwn(REVIEWED, def.componentId) && Object.hasOwn(REVIEWED[def.componentId], prop)
    ? REVIEWED[def.componentId][prop]
    : [];

/** The schema of a property, or of `list.field`, a field of a list property's items, and the property and field. */
function copySchema(def: ComponentDefinition, prop: string): { schema?: PropSchema; list: string; field?: string } {
  const [list, field, ...rest] = prop.split('.');
  const top = Object.hasOwn(def.properties, list) ? def.properties[list] : undefined;
  if (field === undefined) return { schema: top, list };
  if (rest.length || top?.type !== 'list' || top.feed || !Object.hasOwn(top.fields, field)) return { list, field };
  return { schema: top.fields[field], list, field };
}

/** How the check reads a property of a definition, or `list.field`. */
const read = (def: ComponentDefinition, prop: string) => {
  const { list, field } = copySchema(def, prop);
  return copyUses(def.source ?? '', list, def.properties, field);
};

/** Why a property of a definition, or `list.field`, is not copy a Copy Editor may change, or an empty list when it is. */
function notCopy(def: ComponentDefinition, prop: string): string[] {
  if (def.kind !== 'code') return [`${def.componentId} is not code.`];
  // What no copy editor could hold, whatever the code shows, the loader refuses to see declared.
  const unheld = copyFieldProblem(def.properties, prop);
  if (unheld) return [unheld];
  const { schema } = copySchema(def, prop);
  const shown = schema && SHOWN[schema.type];
  if (!shown) return [`${def.componentId}.${prop} is ${schema?.type ?? 'missing'}.`];
  if (schema.type === 'richtext' && schema.codeForm !== 'blocks') return [`${def.componentId}.${prop} is rich text given as paragraphs.`];
  const { uses, problems } = read(def, prop);
  const accepted = reviewed(def, prop);
  const left = problems.filter((p) => !accepted.includes(p));
  if (left.length) return left;
  // A use someone read is how it shows.
  if (!uses.includes(shown) && !problems.length) return [`${def.componentId}.${prop} is never shown.`];
  const other = uses.find((u) => u !== shown && u !== 'presence');
  return other ? [`${def.componentId}.${prop} is also shown as ${other}.`] : [];
}

/** Every property of a definition, and every field of its lists' items as `list.field`. */
const copyCandidates = (def: ComponentDefinition): string[] =>
  Object.entries(def.properties).flatMap(([prop, schema]) =>
    schema.type === 'list' && !schema.feed ? Object.keys(schema.fields).map((field) => `${prop}.${field}`) : [prop]
  );

describe('the copy a bundled theme’s sections declare for a copy editor', () => {
  const declared = (id: string) =>
    Object.fromEntries(pack(id).components.flatMap((def) => (def.copyFields?.length ? [[def.componentId, def.copyFields]] : [])));
  const sorted = (r: Readonly<Record<string, readonly string[]>>) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [...v].sort()]));
  const cases = BUNDLED.flatMap((id) =>
    pack(id).components.flatMap((def) => (def.copyFields ?? []).map((prop) => ({ id, componentId: def.componentId, prop })))
  );

  it('reads every theme the app bundles, Foundation’s two among them', () => {
    expect(BUNDLED).toEqual(expect.arrayContaining(PACKS));
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('$id’s $componentId shows $prop only as copy', ({ id, componentId, prop }) => {
    const def = pack(id).components.find((c) => c.componentId === componentId);
    expect(def, `${id} ${componentId}`).toBeDefined();
    expect(notCopy(def!, prop)).toEqual([]);
  });

  it.each(BUNDLED)('declares all of %s’s copy, so none of it is left to the host by omission', (id) => {
    const found: Record<string, string[]> = {};
    for (const def of pack(id).components) {
      for (const prop of copyCandidates(def)) if (!notCopy(def, prop).length) (found[def.componentId] ??= []).push(prop);
    }
    expect(sorted(declared(id))).toEqual(sorted(found));
  });

  it.each(PACKS)('grants on %s exactly the copy the Builder listed by hand before the release declared it', (id) => {
    expect(sorted(declared(id))).toEqual(sorted(FOUNDATION_COPY));
  });

  it.each(PACKS)('reads every use %s’s release makes that someone reviewed, exactly as it was reviewed', (id) => {
    for (const [componentId, props] of Object.entries(REVIEWED)) {
      const def = pack(id).components.find((c) => c.componentId === componentId)!;
      for (const [prop, accepted] of Object.entries(props))
        expect([...read(def, prop).problems].sort(), `${componentId} ${prop}`).toEqual([...accepted].sort());
      for (const helper of REVIEWED_HELPERS[componentId] ?? [])
        expect(
          def.source!.split('\n').map((l) => l.trim()),
          `${componentId} ${helper}`
        ).toContain(helper);
    }
  });

  it('lets a copy editor reword the release’s button labels, but leaves their links, and the heading that names a search, to the host', () => {
    const def = (componentId: string) => pack('foundation').components.find((c) => c.componentId === componentId)!;
    expect(notCopy(def('hero.split'), 'primaryLabel')).toEqual([]);
    expect(notCopy(def('hero.split'), 'primaryLink')).toEqual([expect.stringMatching(/is link/)]);
    expect(notCopy(def('features.grid'), 'items.link')).toEqual([expect.stringMatching(/is link/)]);
    expect(notCopy(def('site.search'), 'heading')).toContainEqual(expect.stringMatching(/which has an ID/));
    // Reviewed for the form's heading, not the search's.
    expect(notCopy(def('contact.form'), 'heading')).toEqual([]);
  });
});

describe('reading how a section uses a property', () => {
  const properties: Record<string, PropSchema> = {
    heading: { type: 'string', label: 'Heading', default: '' },
    headingLevel: {
      type: 'enum',
      label: 'Level',
      default: 'h2',
      options: [
        { value: 'h2', label: 'H2' },
        { value: 'h3', label: 'H3' }
      ]
    },
    image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } },
    body: { type: 'richtext', label: 'Body', default: [], codeForm: 'blocks' }
  };
  /** A section's source: the runtime's helpers, these properties, then `script` and `markup`. */
  const sample = (markup: string, script = '', imports = '') =>
    [
      '<script>',
      "\timport { has } from '../runtime/util.js';",
      "\timport SoImage from '../runtime/Image.svelte';",
      "\timport SoRichText from '../runtime/RichText.svelte';",
      imports,
      "\tlet { heading = 'Hi', headingLevel = 'h2', image = null, body = [], so_id = undefined } = $props();",
      script,
      '</script>',
      `<section id={so_id}><div>${markup}</div></section>`
    ].join('\n');
  const check = (markup: string, prop = 'heading', script = '', imports = '') =>
    copyUses(sample(markup, script, imports), prop, properties);
  const problems = (markup: string, prop = 'heading', script = '', imports = '') => check(markup, prop, script, imports).problems;

  it('reads presence tests, words, pictures and rich text', () => {
    const r = check(
      '{#if has(heading)}<svelte:element this={headingLevel}>{heading}</svelte:element>{/if}',
      'heading',
      'const shown = $derived(has(heading));'
    );
    expect(r.problems).toEqual([]);
    expect([...r.uses].sort()).toEqual(['presence', 'presence', 'text']);
    expect(check('<figure><SoImage {image} eager sizes="50vw" fallbackAlt="" class="x" /></figure>', 'image')).toEqual({
      uses: ['image'],
      problems: []
    });
    expect(check('<SoRichText data-so-text="body" value={body} class="x" />', 'body')).toEqual({ uses: ['rich'], problems: [] });
    // A presence test in the markup may sit anywhere: it never changes, so neither does what it decides.
    expect(problems('<p>{heading}</p><form aria-describedby={has(heading) ? "a" : undefined}></form>')).toEqual([]);
  });

  it('refuses words that are an attribute, a link’s or a button’s, a raw test, a value worked out, or shown once per item', () => {
    expect(problems('<p title={heading}>{heading}</p>')).toEqual([expect.stringMatching(/title attribute of <p>/)]);
    expect(problems("<p class={['x', heading]}>{heading}</p>")).toEqual([expect.stringMatching(/ArrayExpression/)]);
    expect(problems('<a href="/x"><p>{heading}</p></a>')).toEqual([expect.stringMatching(/inside <a>/)]);
    expect(problems('<button>{heading}</button>')).toEqual([expect.stringMatching(/words of <button>/)]);
    expect(problems('{#if heading}<p>{heading}</p>{/if}')).toEqual([expect.stringMatching(/IfBlock/)]);
    expect(problems('<p>{heading.trim()}</p>')).toEqual([expect.stringMatching(/MemberExpression/)]);
    expect(problems('{#each [1, 2] as n}<p>{heading}</p>{/each}')).toEqual([expect.stringMatching(/inside EachBlock/)]);
    expect(problems('{#await Promise.resolve(1) then n}<p>{heading}</p>{/await}')).toEqual([expect.stringMatching(/inside AwaitBlock/)]);
    expect(problems('{@html heading}')).toEqual([expect.stringMatching(/HtmlTag/)]);
    expect(problems('<p style:heading>{heading}</p>')).toEqual([expect.stringMatching(/StyleDirective/)]);
  });

  it('refuses words in an element that acts, or that something may name by its ID', () => {
    expect(problems('<div role="button" tabindex="0"><span>{heading}</span></div>')).toEqual([
      expect.stringMatching(/inside <div>, which has role/)
    ]);
    expect(problems('<div onclick={() => {}}><p>{heading}</p></div>')).toEqual([expect.stringMatching(/which has onclick/)]);
    expect(problems('<div on:click={() => {}}><p>{heading}</p></div>')).toEqual([expect.stringMatching(/which handles events/)]);
    expect(problems('<h2 id="title">{heading}</h2><form aria-labelledby="title"></form>')).toEqual([
      expect.stringMatching(/inside <h2>, which has an ID/)
    ]);
    expect(problems('<div {...{ role: "link" }}><p>{heading}</p></div>')).toEqual([expect.stringMatching(/spreads/)]);
  });

  it('refuses a heading whose tag is anything but a property choosing headings and paragraphs', () => {
    const level = {
      ...properties,
      headingLevel: {
        ...(properties.headingLevel as Extract<PropSchema, { type: 'enum' }>),
        options: [
          { value: 'h2', label: 'H2' },
          { value: 'a', label: 'Link' }
        ]
      }
    };
    expect(copyUses(sample('<svelte:element this={headingLevel}>{heading}</svelte:element>'), 'heading', level).problems).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    // A choice of headings the component is never given.
    expect(
      copyUses(sample('<svelte:element this={level}>{heading}</svelte:element>'), 'heading', {
        ...properties,
        level: properties.headingLevel
      }).problems
    ).toEqual([expect.stringMatching(/words of SvelteElement/)]);
    // A tag of the script's own, or the markup's.
    expect(problems('<svelte:element this={tag}>{heading}</svelte:element>', 'heading', "const tag = 'a';")).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems("{#if true}{@const tag = 'a'}<svelte:element this={tag}>{heading}</svelte:element>{/if}")).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    // The choosing property itself bound again where the heading is.
    expect(problems("{#if true}{@const headingLevel = 'a'}<svelte:element this={headingLevel}>{heading}</svelte:element>{/if}")).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
  });

  it('reads an item’s heading one level below the section’s only exactly as the release derives it (#2884)', () => {
    const derived = 'const itemHeading = $derived(`h${Math.min(Number(/^h([1-6])$/.exec(headingLevel)?.[1] ?? 2) + 1, 6)}`);';
    const shown = '<svelte:element this={itemHeading}>{heading}</svelte:element>';
    expect(check(shown, 'heading', derived)).toEqual({ uses: ['text'], problems: [] });
    // Any other level worked out from the property, which could be a tag that is not a heading.
    expect(problems(shown, 'heading', derived.replace('?? 2', "?? 'a'"))).toEqual([expect.stringMatching(/words of SvelteElement/)]);
    expect(problems(shown, 'heading', 'const itemHeading = $derived(`${headingLevel}`);')).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    // Not a $derived, assigned again, declared beside another name, named anywhere else, or derived with Math or Number
    // made something else.
    expect(problems(shown, 'heading', derived.replace('$derived(', 'String('))).toEqual([expect.stringMatching(/words of SvelteElement/)]);
    expect(problems(shown, 'heading', derived.replace('const', 'let') + " itemHeading = 'a';")).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems(shown, 'heading', derived.replace('const ', 'const Math = { min: () => 7 }, '))).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems(shown, 'heading', `const Math = { min: () => 'hr' };\n${derived}`)).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems(shown, 'heading', `${derived}\nNumber.isNaN = () => true;\nMath.min = () => 'hr';`)).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems(`{#if true}{@const itemHeading = 'a'}${shown}{/if}`, 'heading', derived)).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
    expect(problems(shown, 'heading', `${derived}\nlet Number = (x) => 9;`)).toEqual([expect.stringMatching(/words of SvelteElement/)]);
    expect(problems(shown, 'heading', `${derived}\n({ a: Math.min } = { a: () => 'hr' });`)).toEqual([
      expect.stringMatching(/words of SvelteElement/)
    ]);
  });

  it('refuses a picture or rich text given anything that changes how the runtime shows it', () => {
    expect(problems('<SoImage image="x{image}" />', 'image')).toEqual([expect.stringMatching(/part of the image given to <SoImage>/)]);
    expect(problems('<SoImage {image} {...{ image: null }} />', 'image')).toEqual([expect.stringMatching(/given SpreadAttribute/)]);
    expect(problems('<SoRichText value={body} list="check" />', 'body')).toEqual([expect.stringMatching(/given “list”/)]);
    expect(problems('<SoImage {image} decorative />', 'image')).toEqual([expect.stringMatching(/given “decorative”/)]);
  });

  it('reads a presence test only where nothing but true or false runs again when the words change', () => {
    const again = [expect.stringMatching(/more than the test may run again/)];
    expect(problems('<p>{heading}</p>', 'heading', 'const shown = $derived(!has(heading) || (has(heading) ? true : false));')).toEqual([]);
    expect(problems('<p>{heading}</p>', 'heading', '$effect(() => { if (has(heading)) console.log(1); });')).toEqual(again);
    expect(problems('<p>{heading}</p>', 'heading', 'function report() { return has(heading); }\n$effect(report);')).toEqual(again);
    expect(problems('<p>{heading}</p>', 'heading', '$inspect(has(heading));')).toEqual(again);
    expect(
      problems('<p>{heading}</p>', 'heading', "const shown = $derived.by(() => { console.log('read'); return has(heading); });")
    ).toEqual(again);
    expect(problems('<p>{heading}</p>', 'heading', '$effect(() => { const shown = $derived(has(heading)); void shown; });')).toEqual(again);
    expect(problems('<p>{heading}</p>', 'heading', 'const shown = $derived(String(has(heading)));')).toEqual(again);
    expect(problems('<p>{heading}</p>{report(has(heading))}', 'heading', 'const report = (v) => v;')).toEqual(again);
  });

  it('takes only the runtime’s own helpers, never a name bound again or imported from elsewhere', () => {
    // `has` bound again, by a parameter or a `let:`, or imported from another module.
    expect(problems('<p>{heading}</p>', 'heading', 'const check = (has) => has(heading);')).toContainEqual(
      expect.stringMatching(/bound again/)
    );
    expect(
      problems(
        '<p>{heading}</p><Pass let:has>{#if has(heading)}<span></span>{/if}</Pass>',
        'heading',
        '',
        "\timport Pass from './Pass.svelte';"
      )
    ).toContainEqual(expect.stringMatching(/bound again/));
    expect(
      problems(
        '<p>{heading}</p><Pass let:check={has}>{#if has(heading)}<span></span>{/if}</Pass>',
        'heading',
        '',
        "\timport Pass from './Pass.svelte';"
      )
    ).toContainEqual(expect.stringMatching(/bound again/));
    expect(
      problems(
        "<p>{heading}</p>{#await Promise.resolve({ check: (s) => s === 'Hi' }) then { check: has }}{#if has(heading)}<span></span>{/if}{/await}"
      )
    ).toContainEqual(expect.stringMatching(/bound again/));
    const elsewhere = copyUses(
      sample('{#if has(heading)}<p>{heading}</p>{/if}').replace("'../runtime/util.js'", "'./runtime/util.js'"),
      'heading',
      properties
    );
    expect(elsewhere.problems).toEqual([expect.stringMatching(/CallExpression/)]);
    const rich = copyUses(
      sample('<SoRichText value={body} />').replace("'../runtime/RichText.svelte'", "'./runtime/RichText.svelte'"),
      'body',
      properties
    );
    expect(rich.problems).toEqual([expect.stringMatching(/value attribute of <SoRichText>/)]);
    // SoImage bound again inside the markup.
    expect(
      problems('{#if true}{@const SoImage = Other}<SoImage {image} />{/if}', 'image', '', "\timport Other from './Other.svelte';")
    ).toContainEqual(expect.stringMatching(/bound again/));
    // The property itself bound again.
    expect(problems('<p>{heading}</p>', 'heading', 'function f(heading) {}')).toContainEqual(expect.stringMatching(/bound again besides/));
  });

  it('reads a field of a list’s items shown in its own rows, and the words of the runtime’s link (#2191)', () => {
    const list: Record<string, PropSchema> = {
      ...properties,
      items: {
        type: 'list',
        label: 'Cards',
        itemLabel: 'Card',
        default: [],
        fields: {
          title: { type: 'string', label: 'Title', default: '' },
          link: { type: 'link', label: 'Link', default: { type: 'none', target: '' } }
        }
      }
    };
    const imports = "\timport SoLink from '../runtime/Link.svelte';";
    const rows = (markup: string, script = '') =>
      copyUses(sample(markup, script, imports).replace('body = [],', 'body = [], items = [],'), 'items', list, 'title');
    const shown = rows(
      '{#if has(items)}<ul>{#each items as item (item.id)}<li class={["x", item.id]}><h3>{item.title}</h3>{#if has(item.title)}<SoLink link={item.link}>{item.title}</SoLink>{/if}</li>{/each}</ul>{/if}'
    );
    expect(shown).toEqual({ uses: ['text', 'presence', 'text'], problems: [] });
    // Two lists of the same rows (a tab and its panel), and a helper that reads only another field.
    expect(
      rows(
        '{#each items as item}<p>{item.title}</p>{/each}{#each items as item}<p class={key(item)}>{item.title}</p>{/each}',
        'const key = (item) => item.id;'
      )
    ).toEqual({ uses: ['text', 'text'], problems: [] });
    expect(rows('{#each items as item}<SoLink link={item.link} card="span">{item.title}</SoLink>{/each}').problems).toEqual([]);

    const problems = (markup: string, script = '') => rows(markup, script).problems;
    expect(problems('{#each items as item}<p title={item.title}>{item.title}</p>{/each}')).toEqual([
      expect.stringMatching(/“items.title” at line \d+ is the title attribute of <p>/)
    ]);
    expect(problems('{#each items as item}<p>{show(item)}</p>{/each}', 'const show = (item) => item.title;')).toEqual([
      expect.stringMatching(/is read by show\(\)/)
    ]);
    expect(problems('{#each items as item}<p>{String(item)}</p>{/each}')).toEqual([expect.stringMatching(/its row is handed on whole/)]);
    expect(problems('{#each items as item}<p>{item[heading]}</p>{/each}')).toEqual([expect.stringMatching(/its row is handed on whole/)]);
    expect(problems('{#each items as item}{#each [1, 2] as n}<p>{item.title}</p>{/each}{/each}')).toEqual([
      expect.stringMatching(/inside EachBlock/)
    ]);
    expect(problems('{#each items as item}<a href="/x">{item.title}</a>{/each}')).toEqual([expect.stringMatching(/words of <a>/)]);
    expect(problems('{#each items as item}<SoLink link={item.link} onclick={() => {}}>{item.title}</SoLink>{/each}')).toEqual([
      expect.stringMatching(/inside <SoLink>, which has onclick/)
    ]);
    // The list used otherwise, or its row bound again under the same name.
    expect(problems('{#each items.slice(1) as item}<p>{item.title}</p>{/each}')).toEqual([
      expect.stringMatching(/“items” at line \d+ is used in a MemberExpression/)
    ]);
    expect(problems('{#each items as item}<p>{item.title}</p>{/each}', 'const item = 1;')).toEqual([
      expect.stringMatching(/row bound other than by a plain name of its own/)
    ]);
    expect(problems('{#each items as { title }}<p>{title}</p>{/each}')).toEqual([
      expect.stringMatching(/row bound other than by a plain name of its own/)
    ]);
    // An inner list's own list and its `{:else}` are outside its row: the name there is still the outer row.
    expect(
      problems('{#each items as item}<p>{item.title}</p>{#each [item.title] as item}<p title={item}>x</p>{/each}{/each}')
    ).toContainEqual(expect.stringMatching(/“items.title” at line \d+ is used in a ArrayExpression/));
    expect(
      problems('{#each items as item}<p>{item.title}</p>{#each [] as item}<i>{item}</i>{:else}<p title={item.title}>x</p>{/each}{/each}')
    ).toContainEqual(expect.stringMatching(/title attribute of <p>/));
    // A helper that reads the field says so, and what its answer is used as; one the row cannot be followed into is the row handed on.
    expect(problems('{#each items as item}<a href={show(item)}>x</a>{/each}', 'const show = (item) => item.title;')).toEqual([
      expect.stringMatching(/is read by show\(\)/),
      expect.stringMatching(/href attribute of <a>/)
    ]);
    expect(
      problems('{#each items as item (pick(item))}<p>{item.title}</p>{/each}', 'function pick(r) { return arguments[0].title; }')
    ).toContainEqual(expect.stringMatching(/its row is handed on whole/));
    expect(
      problems('{#each items as item}<p title={pick(item)}>{item.title}</p>{/each}', 'let pick = (r) => r.id;\npick = (r) => r.title;')
    ).toContainEqual(expect.stringMatching(/its row is handed on whole/));
    expect(
      problems('{#each items as item}<p title={pick(...[], item)}>{item.title}</p>{/each}', 'const pick = (r, s) => s.id;')
    ).toContainEqual(expect.stringMatching(/its row is handed on whole/));
    expect(
      problems(
        '{#each items as item}<p title={pick(item)}>{item.title}</p>{/each}',
        'function pick(r) { return r.id; }\nfor (pick of [(r) => r.title]) {}'
      )
    ).toContainEqual(expect.stringMatching(/its row is handed on whole/));
    // A snippet under the runtime helper's name is not the runtime's, nor is the helper given more to choose by.
    const imports2 = "\timport SoLink from '../runtime/Link.svelte';\n\timport { activeItem } from '../runtime/util.js';";
    const withHelper = (markup: string) =>
      copyUses(sample(markup, '', imports2).replace('body = [],', 'body = [], items = [],'), 'items', list, 'title').problems;
    expect(withHelper('<p>{activeItem(items, null, 0)}</p>{#each items as item}<p>{item.title}</p>{/each}')).toEqual([]);
    expect(
      withHelper(
        '{#snippet activeItem(rows)}<p title={rows[0].title}>x</p>{/snippet}{@render activeItem(items)}{#each items as item}<p>{item.title}</p>{/each}'
      )
    ).toContainEqual(expect.stringMatching(/bound again/));
    expect(withHelper('<p>{activeItem(items)}</p>{#each items as item}<p>{item.title}</p>{/each}')).toEqual([
      expect.stringMatching(/“items” at line \d+ is used in a CallExpression/)
    ]);
    // The runtime's link with no destination renders as the element `card` names: only a plain one.
    expect(problems('{#each items as item}<SoLink link={item.link} card="style">{item.title}</SoLink>{/each}')).toEqual([
      expect.stringMatching(/words of <SoLink>/)
    ]);
  });

  it('follows words handed to a snippet of the section’s own that only lays them out, and nothing else a snippet does (#3184)', () => {
    const clock = 'const R = /(?<![\\d:])(\\d{1,2}:\\d{2}\\s*[–-]\\s*\\d{1,2}:\\d{2})(?![\\d:])/u;';
    const prose =
      '{#snippet prose(copy)}{#if R.test(copy)}{#each String(copy).split(R) as part, i (i)}{#if i % 2}<bdo dir="ltr">{part}</bdo>{:else}{part}{/if}{/each}{:else}{copy}{/if}{/snippet}';
    expect(check(`${prose}<p>{@render prose(heading)}</p>`, 'heading', clock)).toEqual({ uses: ['text'], problems: [] });
    expect(check('{#snippet plain(copy)}{copy}{/snippet}{#if has(heading)}<h2>{@render plain(heading)}</h2>{/if}')).toEqual({
      uses: ['presence', 'text'],
      problems: []
    });
    // A snippet that never shows what it is given shows other words: it is not shown at all.
    expect(check('{#snippet fixed(copy)}Email us{/snippet}<p>{@render fixed(heading)}</p>')).toEqual({ uses: [], problems: [] });

    // Where it is rendered is read as any words are.
    expect(problems(`${prose}<button>{@render prose(heading)}</button>`, 'heading', clock)).toEqual([
      expect.stringMatching(/words of <button>/)
    ]);
    expect(problems(`${prose}<p id="x">{@render prose(heading)}</p>`, 'heading', clock)).toEqual([
      expect.stringMatching(/inside <p>, which has an ID/)
    ]);
    // Anything else the snippet does with it.
    expect(problems('{#snippet tip(copy)}<span title={copy}>{copy}</span>{/snippet}<p>{@render tip(heading)}</p>')).toEqual([
      expect.stringMatching(/used in a ExpressionTag inside a Attribute in tip\(\)/),
      expect.stringMatching(/shown inside <span> in tip\(\)/)
    ]);
    expect(problems('{#snippet loud(copy)}{copy.toUpperCase()}{/snippet}<p>{@render loud(heading)}</p>')).toEqual([
      expect.stringMatching(/used in a MemberExpression inside a CallExpression in loud\(\)/)
    ]);
    expect(problems('{#snippet again(copy)}{#each [1] as copy}{copy}{/each}{/snippet}<p>{@render again(heading)}</p>')).toEqual([
      expect.stringMatching(/binds “copy” again/)
    ]);
    // A split that drops what it matches, at a pattern the script may change, or pieces shown as more than words.
    expect(problems(`${prose}<p>{@render prose(heading)}</p>`, 'heading', 'const R = /\\d+:\\d+/;')).toEqual([
      expect.stringMatching(/used in a CallExpression inside a MemberExpression in prose\(\)/)
    ]);
    expect(problems(`${prose}<p>{@render prose(heading)}</p>`, 'heading', 'let R = /(\\d+:\\d+)/;')).toContainEqual(
      expect.stringMatching(/used in a CallExpression inside a IfBlock in prose\(\)/)
    );
    expect(
      problems(
        `${prose.replace('<bdo dir="ltr">', '<b class="x">').replace('</bdo>', '</b>')}<p>{@render prose(heading)}</p>`,
        'heading',
        clock
      )
    ).toEqual([expect.stringMatching(/split into pieces shown other than as words/)]);
    // A snippet that is not the only thing of its name, or is handed the words in some other shape, is not followed.
    expect(problems(`${prose}<p>{@render prose(heading)}</p>`, 'heading', `${clock}\nconst prose = 1;`)).toContainEqual(
      expect.stringMatching(/used in a CallExpression inside a RenderTag/)
    );
    expect(problems(`${prose}<p>{@render prose(heading.trim())}</p>`, 'heading', clock)).toEqual([
      expect.stringMatching(/MemberExpression/)
    ]);

    // A list's field, shown in its row through the same snippet.
    const list: Record<string, PropSchema> = {
      ...properties,
      items: {
        type: 'list',
        label: 'Cards',
        itemLabel: 'Card',
        default: [],
        fields: { text: { type: 'string', label: 'Text', default: '' } }
      }
    };
    const rows = (markup: string) => copyUses(sample(markup, clock).replace('body = [],', 'body = [], items = [],'), 'items', list, 'text');
    expect(rows(`${prose}{#each items as item (item.id)}<p>{@render prose(item.text)}</p>{/each}`)).toEqual({
      uses: ['text'],
      problems: []
    });
    expect(rows(`${prose}{#each items as item (item.id)}<a href="/x">{@render prose(item.text)}</a>{/each}`).problems).toEqual([
      expect.stringMatching(/“items.text” at line \d+ is the words of <a>/)
    ]);
  });

  it('splits words only where every character of them is kept', () => {
    for (const keeps of [
      '(?<![\\p{N}:])(\\p{Nd}{1,2}:\\p{Nd}{2}[ \\t]*[–—-][ \\t]*\\p{Nd}{1,2}:\\p{Nd}{2})(?![\\p{N}:])',
      '(?=\\.)',
      '(a|b)',
      '(?<x>[,;])'
    ])
      expect(keepsEveryCharacter(keeps), keeps).toBe(true);
    for (const drops of [',', '\\.', '[,]', '(a)b', '(a)(b)', '((a))', '(a)+', '(?:a)', '(a)|b', '(?=(a))'])
      expect(keepsEveryCharacter(drops), drops).toBe(false);
  });

  it('cannot follow a property taken under another name, not taken at all, or taken twice', () => {
    const renamed = sample('<p>{heading}</p>').replace("heading = 'Hi'", "heading: label = 'Hi'");
    expect(copyUses(renamed, 'heading', properties).problems).toContainEqual(expect.stringMatching(/under another name/));
    expect(problems('<p>{heading}</p>', 'nothing')).toEqual([expect.stringMatching(/not taken from \$props\(\)/)]);
    expect(problems('<p>{heading}</p>', 'heading', 'let { ...rest } = $props();')).toContainEqual(expect.stringMatching(/more than once/));
  });
});

type Ast = { type: string; start?: number; name?: string; [k: string]: unknown };

/** Every node of a parsed component, each with the nodes it sits in, outermost first. */
function* nodes(n: unknown, above: Ast[] = []): Generator<{ node: Ast; above: Ast[] }> {
  if (!n || typeof n !== 'object') return;
  if (Array.isArray(n)) {
    for (const c of n) yield* nodes(c, above);
    return;
  }
  const node = n as Ast;
  if (typeof node.type === 'string') yield { node, above };
  const inside = typeof node.type === 'string' ? [...above, node] : above;
  for (const [k, v] of Object.entries(node)) if (k !== 'metadata' && k !== 'parent' && k !== 'loc') yield* nodes(v, inside);
}

/**
 * Why the code does not plainly show slot `slot` once, or an empty list when it does: `slot_<slot>` is taken by its
 * own name from the one `$props()`, which gathers no rest, and is named once more, as `{@render slot_<slot>?.()}`
 * with nothing between it and the markup's top but plain elements.
 */
function notOnce(def: ComponentDefinition, slot: string): string[] {
  if (def.kind !== 'code' || typeof def.source !== 'string') return [`${def.componentId} is not code.`];
  if (!def.slots || !Object.hasOwn(def.slots, slot)) return [`${def.componentId} declares no ${slot} slot.`];
  const name = `slot_${slot}`;
  const all = [...nodes(parse(def.source, { modern: true }))];
  const props = all.filter(
    ({ node }) => node.type === 'CallExpression' && (node.callee as Ast).type === 'Identifier' && (node.callee as Ast).name === '$props'
  );
  if (props.length !== 1) return [`${def.componentId} calls $props() ${props.length} times.`];
  const pattern = props[0].above.at(-1)?.type === 'VariableDeclarator' ? (props[0].above.at(-1)!.id as Ast) : undefined;
  if (pattern?.type !== 'ObjectPattern') return [`${def.componentId} does not destructure $props().`];
  const entries = pattern.properties as Ast[];
  if (entries.some((p) => p.type === 'RestElement')) return [`${def.componentId} gathers the rest of its props.`];
  const keyOf = (p: Ast) => ((p.key as Ast)?.type === 'Literal' ? String((p.key as Ast).value) : (p.key as Ast)?.name);
  const takes = entries.filter((p) => keyOf(p) === name);
  const taken = takes[0];
  if (takes.length !== 1 || !taken.shorthand) return [`${def.componentId} does not take ${name} once, by its own name.`];
  const named = new Map<number, { node: Ast; above: Ast[] }>();
  for (const x of all) if (x.node.type === 'Identifier' && x.node.name === name) named.set(x.node.start!, x);
  const elsewhere = [...named.values()].filter(({ above }) => !above.includes(taken));
  if (elsewhere.length !== 1) return [`${def.componentId} names ${name} ${elsewhere.length} times outside $props().`];
  const { above } = elsewhere[0];
  const tag = above.findLastIndex((a) => a.type === 'RenderTag');
  if (tag < 0) return [`${def.componentId} uses ${name} other than to render it.`];
  const call = above.slice(tag + 1).find((a) => a.type === 'CallExpression');
  if (!call || (call.arguments as unknown[]).length || (call.callee as Ast) !== elsewhere[0].node)
    return [`${def.componentId} renders ${name} other than as ${name}?.().`];
  // A template's content is never shown.
  const around = above
    .slice(0, tag)
    .filter((a) => a.type !== 'Root' && a.type !== 'Fragment' && (a.type !== 'RegularElement' || a.name === 'template'));
  return around.length ? [`${def.componentId} renders ${name} inside ${around.map((a) => a.type).join(', ')}.`] : [];
}

describe('the slots of Foundation’s layouts that show once (#1781)', () => {
  const cases = PACKS.flatMap((id) =>
    Object.entries(SHIPPED_ONCE_SLOTS).flatMap(([componentId, slots]) => slots.map((slot) => ({ id, componentId, slot })))
  );

  it.each(cases)('$id’s $componentId shows its $slot slot once', ({ id, componentId, slot }) => {
    const def = pack(id).components.find((c) => c.componentId === componentId);
    expect(def, `${id} ${componentId}`).toBeDefined();
    expect(notOnce(def!, slot)).toEqual([]);
    expect(shippedOnceSlots(def!)).toContain(slot);
  });

  it('reads what shows a slot more than once, or not plainly once', () => {
    const def = pack('foundation').components.find((c) => c.componentId === 'layout.section')!;
    const outlet = '{@render slot_content?.()}';
    expect(def.source).toContain(outlet);
    const as = (code: string) => notOnce({ ...def, source: def.source!.replace(outlet, code) }, 'content');
    expect(as(`${outlet}${outlet}`)).not.toEqual([]);
    expect(as(`{#each [1, 2] as _}${outlet}{/each}`)).not.toEqual([]);
    expect(as(`{#if so_id}${outlet}{/if}`)).not.toEqual([]);
    expect(as(`<svelte:boundary>${outlet}</svelte:boundary>`)).not.toEqual([]);
    expect(as(`{#snippet twice()}${outlet}{/snippet}{@render twice()}{@render twice()}`)).not.toEqual([]);
    expect(as('{@render slot_content?.(1)}')).not.toEqual([]);
    expect(as(`<template>${outlet}</template>`)).not.toEqual([]);
    expect(as('')).not.toEqual([]);
    // Taken again under another name, from the script or from $props() itself, and shown under it.
    const script = (find: string, put: string) =>
      notOnce({ ...def, source: def.source!.replace(find, put).replace(outlet, `${outlet}{@render again?.()}`) }, 'content');
    expect(script('</script>', 'const again = $derived(slot_content);\n</script>')).not.toEqual([]);
    expect(script('slot_content = undefined,', "slot_content = undefined,\n\t\t'slot_content': again,")).not.toEqual([]);
    expect(notOnce(def, 'content')).toEqual([]);
  });

  it('grants exactly these layouts’ slots', () => {
    expect(SHIPPED_ONCE_SLOTS).toEqual({
      'layout.section': ['content'],
      'layout.split': ['primary', 'secondary'],
      'shell.footer': ['newsletter']
    });
  });

  it('counts none for a layout changed from what the app ships, or a section that is not a listed layout', () => {
    const section = pack('foundation').components.find((c) => c.componentId === 'layout.section')!;
    expect(shippedOnceSlots(section)).toEqual(['content']);
    expect(
      shippedOnceSlots({
        ...section,
        source: section.source!.replace('{@render slot_content?.()}', '{@render slot_content?.()}{@render slot_content?.()}')
      })
    ).toEqual([]);
    expect(shippedOnceSlots({ ...section, owner: 'project' })).toEqual([]);
    expect(shippedOnceSlots({ ...section, name: 'Band (mine)' })).toEqual([]);
    expect(shippedOnceSlots({ ...section, slots: { ...section.slots, aside: { label: 'Aside' } } })).toEqual([]);
    const hero = pack('foundation').components.find((c) => c.componentId === 'hero.split')!;
    expect(shippedOnceSlots(hero)).toEqual([]);
  });
});

describe('a section as a publication carries it', () => {
  it('is read as shipped whatever order its keys were written in, but not with its fields or parts in another order (#4613)', async () => {
    const { withoutCodeMarkers } = await import('../../src/main/codecheck');
    // Every object's keys the other way round, but for the records whose order the editor shows.
    const reversed = <T>(v: T, path: string[] = []): T =>
      Array.isArray(v)
        ? (v.map((x, i) => reversed(x, [...path, String(i)])) as T)
        : v && typeof v === 'object'
          ? (Object.fromEntries(
              (definitionKeepsOrder(path) ? Object.entries(v) : Object.entries(v).reverse()).map(([k, x]) => [k, reversed(x, [...path, k])])
            ) as T)
          : v;
    const foundation = findTheme('foundation')!.components;
    const gallery = foundation.find((c) => c.componentId === 'media.gallery')!;
    const turned = reversed(gallery);
    expect(Object.keys(turned)).toEqual(Object.keys(gallery).reverse());
    expect(rendersAsShipped(turned)).toBe(true);
    expect(bundledRendering(turned)).toBe(gallery);
    expect(Object.keys(shippedHashes({ components: { [gallery.id]: gallery } }))).toEqual([gallery.id]);
    expect(shippedHashes({ components: { [gallery.id]: turned } })).toEqual(shippedHashes({ components: { [gallery.id]: gallery } }));
    const clean = reversed({ ...gallery, source: await withoutCodeMarkers(gallery.source!) });
    expect(bundledRendering(clean)).toBe(gallery);
    expect(bundledRendering({ ...turned, name: 'Gallery (mine)' })).toBeUndefined();
    // The images' fields in another order are offered in that order, so a live session's guest is never handed the
    // shipped copy in place of the host's.
    const images = gallery.properties.images as PropSchema & { fields: Record<string, PropSchema> };
    expect(Object.keys(images.fields).length).toBeGreaterThan(1);
    const reordered = {
      ...gallery,
      properties: { ...gallery.properties, images: { ...images, fields: Object.fromEntries(Object.entries(images.fields).reverse()) } }
    } as ComponentDefinition;
    expect(bundledRendering(reordered)).toBeUndefined();
    expect(shippedHashes({ components: { [gallery.id]: reordered } })).toEqual({});
    // Nor with its parts in another order.
    const hero = foundation.find((c) => c.componentId === 'hero.split')!;
    expect(Object.keys(hero.parts).length).toBeGreaterThan(1);
    expect(bundledRendering(reversed(hero))).toBe(hero);
    expect(bundledRendering({ ...hero, parts: Object.fromEntries(Object.entries(hero.parts).reverse()) })).toBeUndefined();
    // Nor with its painted rules in another order, where a later one's styles win.
    expect(Object.keys(hero.paint!.rules!).length).toBeGreaterThan(1);
    const repainted = { ...hero, paint: { ...hero.paint!, rules: Object.fromEntries(Object.entries(hero.paint!.rules!).reverse()) } };
    expect(bundledRendering(repainted)).toBeUndefined();
    expect(shippedHashes({ components: { [hero.id]: repainted } })).toEqual({});
    // A property called `fields` is a property like any other: the order of what it says of itself means nothing.
    const form = foundation.find((c) => c.componentId === 'contact.form')!;
    const own = form.properties.fields as unknown as Record<string, unknown>;
    expect(Object.keys(own).length).toBeGreaterThan(1);
    const written = {
      ...form,
      properties: { ...form.properties, fields: Object.fromEntries(Object.entries(own).reverse()) as unknown as PropSchema }
    } as ComponentDefinition;
    expect(bundledRendering(written)).toBe(form);
    expect(bundledRendering(reversed(form))).toBe(form);
  });

  it('is read as shipped with its editor markers taken out exactly as the exports take them out, and only then (#1351)', async () => {
    const { withoutCodeMarkers } = await import('../../src/main/codecheck');
    let checked = 0;
    // Every bundled theme's, since each one's outlines (#3807) and marked text (#3808) are read for a publication too.
    for (const pack of listThemes().filter((t) => t.source === 'bundled')) {
      for (const def of pack.components) {
        if (def.kind !== 'code' || typeof def.source !== 'string') continue;
        const clean = await withoutCodeMarkers(def.source);
        // What the check expects of a publication is what the export writes, to the byte.
        expect(unmarkedSource(def.source), `${pack.id} ${def.componentId}`).toBe(clean);
        expect(clean, `${pack.id} ${def.componentId}`).not.toContain('so_text');
        expect(() => compile(clean, { generate: 'server', runes: true }), `${pack.id} ${def.componentId}`).not.toThrow();
        expect(bundledRendering({ ...def, source: clean }), `${pack.id} ${def.componentId}`).toBe(def);
        expect(rendersAsShipped({ ...def, source: clean }), `${pack.id} ${def.componentId}`).toBe(
          ['foundation', 'foundation-alt'].includes(pack.id)
        );
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(40);
    const bento = findTheme('foundation')!.components.find((c) => c.componentId === 'features.bento')!;
    const clean = await withoutCodeMarkers(bento.source!);
    // Words that only look like a marker are the section's own, and any other change is the definition's own code.
    const title = clean.indexOf('{featured?.title}') + '{featured?.title}'.length;
    expect(title).toBeGreaterThan(20);
    expect(rendersAsShipped({ ...bento, source: clean.slice(0, title) + ' data-so-text="sample"' + clean.slice(title) })).toBe(false);
    expect(rendersAsShipped({ ...bento, source: clean.replace('{featured?.title}', '{featured?.description}') })).toBe(false);
    expect(bundledRendering({ ...bento, source: clean.replace('{featured?.title}', '{featured?.description}') })).toBeUndefined();
    expect(bundledRendering({ ...bento, source: clean, name: 'Bento (mine)' })).toBeUndefined();
    expect(rendersAsShipped({ ...bento, source: clean, name: 'Bento (mine)' })).toBe(false);
    expect(
      rendersAsShipped({
        ...bento,
        source: clean,
        properties: { ...bento.properties, heading: { ...bento.properties.heading, default: 'Mine' } as PropSchema }
      })
    ).toBe(false);
  });

  it('carries another bundled theme’s declared paint, but frames its pictures only as its own code draws them (#3809)', () => {
    const before = listThemes();
    registerPacks([...before, foundationAs('acme', ['hero.split', 'features.bento'])]);
    try {
      const acme = findTheme('acme')!;
      const hero = acme.components.find((c) => c.componentId === 'hero.split')!;
      const bento = acme.components.find((c) => c.componentId === 'features.bento')!;
      for (const d of [hero, bento]) expect(d.source).toContain('so_text');
      const published = (d: ComponentDefinition) => ({ ...d, source: unmarkedSource(d.source!) });
      // The contrast check reads a publication's copy as the section it is, and Foundation's own checks don't.
      expect(bundledRendering(published(hero))).toBe(hero);
      expect(bundledPaint(published(hero))).toBe(hero.paint);
      expect(rendersAsShipped(published(hero))).toBe(false);
      // Zoom image needs the code itself.
      expect(bundledClippedPictures(bento)).toEqual(['featuredImage', 'cardImage']);
      expect(bundledClippedPictures(published(bento))).toEqual([]);
    } finally {
      registerPacks(before);
    }
  });
});
