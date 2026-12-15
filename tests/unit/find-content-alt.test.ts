/**
 * Find and Replace reads the alternative text of the site's images (#4140): on pages, in the shared header and footer,
 * in collection layouts and in entries' pictures. A match is labelled as alt text, opens at the image's description,
 * and a replacement changes only the words, in the same undoable batch as the rest.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, GraphNode, ImageValue, InstanceNode, ProjectState, PropSchema, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { soImageReads } from '@generator/checks';
import { contentFields, entryTarget, findContent, planReplace, type ContentMatch } from '@shared/find-content';
import { ProjectSession } from '../../src/main/project/session';
import { projectDesign } from './fixtures/packs';

const HERO = 'A bright living room with oak furniture and linen curtains';
const starter = (images = true) => createStarterState('business', 'Test Studio', images);
const pageAt = (s: ProjectState, route: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.route === route)!;
const heroOf = (s: ProjectState) =>
  Object.values(pageAt(s, '/').nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && (n.props.image as ImageValue | undefined)?.alt === HERO
  )!;
const imageOf = (s: ProjectState, n: number) => Object.values(s.assets.assets).filter((a) => a.kind === 'image')[n].id;
const row = (m: ContentMatch) => [m.field.where, m.field.label, m.match, m.blocked ?? null];
const replace = (s: ProjectState, ms: ContentMatch[], replacement: string) => {
  const plan = planReplace(s, ms, replacement);
  expect(plan.error).toBeUndefined();
  return { plan, after: applyOperations(s, plan.operations).state };
};

describe('finding alt text on pages', () => {
  it.each([true, false])(
    'finds the Business home hero’s alt text (sample pictures: %s) and opens it at the image’s description',
    (images) => {
      const s = starter(images);
      const hero = heroOf(s);
      const ms = findContent(s, 'linen curtains');
      expect(ms.map(row)).toEqual([['Home', 'Image › Alt text', 'linen curtains', null]]);
      expect(ms[0].field.destination).toEqual({
        kind: 'prop',
        owner: { kind: 'page', id: pageAt(s, '/').id },
        nodeId: hero.id,
        prop: 'image',
        control: 'alt'
      });
    }
  );

  it('replaces the words alone: the picture, the library’s suggestion and every other image stay as they were', () => {
    const s = starter();
    const hero = heroOf(s);
    const was = structuredClone(hero.props.image as ImageValue);
    const library = structuredClone(s.assets.assets);
    const { plan, after } = replace(s, findContent(s, 'linen curtains'), 'wool drapes');
    expect(plan.operations).toEqual([
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: pageAt(s, '/').id },
        nodeId: hero.id,
        prop: 'image',
        value: { ...was, alt: 'A bright living room with oak furniture and wool drapes' }
      }
    ]);
    expect(plan.changes.map((c) => [c.field.label, c.before, c.after])).toEqual([
      ['Image › Alt text', HERO, 'A bright living room with oak furniture and wool drapes']
    ]);
    expect(after.assets.assets).toEqual(library);
    expect(findContent(after, 'linen curtains')).toEqual([]);
    expect(findContent(after, 'wool drapes').map(row)).toEqual([['Home', 'Image › Alt text', 'wool drapes', null]]);
  });

  it('labels a list row’s picture by its row, and opens it in that row', () => {
    const s = starter();
    const ms = findContent(s, 'Portrait of Hannah Wells');
    expect(ms.map(row)).toEqual([['About', 'People › Hannah Wells › Portrait › Alt text', 'Portrait of Hannah Wells', null]]);
    const dest = ms[0].field.destination as { kind: string; itemId?: string; field?: string; control?: string };
    expect([dest.kind, typeof dest.itemId, dest.field, dest.control]).toEqual(['prop', 'string', 'portrait', 'alt']);
    const { after } = replace(s, ms, 'Hannah Wells, founder');
    expect(findContent(after, 'Hannah Wells, founder').map(row)).toEqual([
      ['About', 'People › Hannah Wells › Portrait › Alt text', 'Hannah Wells, founder', null]
    ]);
  });

  it('leaves out a decorative image and one without words, which say nothing to a screen reader', () => {
    const s = starter();
    const hero = heroOf(s);
    const image = hero.props.image as ImageValue;
    hero.props.image = { ...image, decorative: true };
    expect(findContent(s, 'linen curtains')).toEqual([]);
    hero.props.image = { ...image, alt: '   ' };
    expect(contentFields(s).filter((f) => f.alt && f.nodeId === hero.id)).toEqual([]);
  });

  it('finds a page’s own image element and changes it with its picture kept', () => {
    const s = starter();
    const about = pageAt(s, '/about/');
    const image: ImageValue = { assetId: imageOf(s, 0), alt: 'The Test Studio kiln at dusk' };
    about.nodes.n_pic = { id: 'n_pic', kind: 'image', image } as GraphNode;
    about.rootIds.push('n_pic');
    const ms = findContent(s, 'kiln at dusk');
    expect(ms.map((m) => [m.field.where, m.field.label.endsWith(' › Alt text'), m.blocked ?? null])).toEqual([['About', true, null]]);
    expect(ms[0].field.destination).toEqual({
      kind: 'prop',
      owner: { kind: 'page', id: about.id },
      nodeId: 'n_pic',
      prop: 'image',
      control: 'alt'
    });
    const { plan } = replace(s, ms, 'oven at night');
    expect(plan.operations).toEqual([
      {
        type: 'node.setContent',
        owner: { kind: 'page', id: about.id },
        nodeId: 'n_pic',
        field: 'image',
        value: { ...image, alt: 'The Test Studio oven at night' }
      }
    ]);
  });

  it('finds the shared header’s logo once, for every page that shows it, while the site’s name does not stand beside it', () => {
    const s = starter();
    const header = Object.values(s.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
    header.props.logo = { assetId: imageOf(s, 0), alt: 'Test Studio monogram' };
    header.props.showSiteName = false;
    const ms = findContent(s, 'monogram');
    expect(ms.map((m) => [m.field.where, m.field.label, m.field.sharedPages! > 1, m.blocked ?? null])).toEqual([
      ['Header', 'Logo › Alt text', true, null]
    ]);
    // Beside the site's name the logo is decorative: the brand is announced once, by the name.
    header.props.showSiteName = true;
    expect(findContent(s, 'monogram')).toEqual([]);
    // A name of spaces shows nothing beside it, and the logo names the site again.
    const name = header.props.siteName;
    header.props.siteName = '   ';
    expect(findContent(s, 'monogram').map((m) => m.field.label)).toEqual(['Logo › Alt text']);
    header.props.siteName = name;
    header.props.showSiteName = false;
    const { after } = replace(s, ms, 'wordmark');
    const logo = Object.values(after.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!.props.logo;
    expect(logo).toEqual({ assetId: imageOf(s, 0), alt: 'Test Studio wordmark' });
  });

  it('finds an image in a collection’s layout and opens it there', () => {
    const s = applyOperations(starter(), [{ type: 'collection.create', collectionId: 'posts', name: 'Posts' }]).state;
    const template = s.collections.posts.settings.template!;
    template.nodes.n_band = {
      id: 'n_band',
      kind: 'image',
      image: { assetId: imageOf(s, 1), alt: 'A banner of studio sketches' }
    } as GraphNode;
    template.rootIds.push('n_band');
    const ms = findContent(s, 'studio sketches');
    expect(ms.map((m) => [m.field.where, m.blocked ?? null])).toEqual([['Posts layout', null]]);
    expect(ms[0].field.destination).toEqual({
      kind: 'prop',
      owner: { kind: 'template', id: 'posts' },
      nodeId: 'n_band',
      prop: 'image',
      control: 'alt'
    });
    const { after } = replace(s, ms, 'site drawings');
    expect((after.collections.posts.settings.template!.nodes.n_band as { image: ImageValue }).image.alt).toBe('A banner of site drawings');
  });

  it('leaves out a page card’s picture taken from its linked page, which a change to the card would pin there', () => {
    const s0 = starter();
    const home = pageAt(s0, '/');
    const about = pageAt(s0, '/about/');
    const pic = imageOf(s0, 0);
    const s = applyOperations(s0, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: home.id },
        componentId: 'content.pages',
        props: { items: [{ pageLink: { type: 'page', target: about.id }, title: 'Card under test' }] }
      } as EditOperation
    ]).state;
    s.assets.assets[pic].altSuggestion = 'The studio front window';
    s.pages[about.id].seo = { ...s.pages[about.id].seo, socialImage: pic };
    expect(findContent(s, 'front window')).toEqual([]);
    // Given a picture of its own, the card says its own words, found and changed on the card.
    const card = Object.values(s.pages[home.id].nodes).find(
      (n): n is InstanceNode =>
        n.kind === 'instance' && (n.props.items as Array<{ title?: string }> | undefined)?.[0]?.title === 'Card under test'
    )!;
    (card.props.items as Array<Record<string, unknown>>)[0].image = { assetId: pic, alt: 'Our own front window' };
    const ms = findContent(s, 'front window');
    expect(ms.map((m) => [m.field.where, m.blocked ?? null])).toEqual([['Home', null]]);
    expect(ms[0].field.destination).toMatchObject({ kind: 'prop', nodeId: card.id, prop: 'items', field: 'image', control: 'alt' });
  });

  it('finds a design’s card’s own words for its empty picture while its linked page gives none', () => {
    const s0 = starter();
    const about = pageAt(s0, '/about/');
    const design = projectDesign(s0, {
      componentId: 'project.cards',
      name: 'Cards',
      properties: {
        cards: {
          type: 'list',
          label: 'Cards',
          itemLabel: 'Card',
          fields: {
            pageLink: { type: 'link', label: 'Page', default: { type: 'none', target: '' } },
            title: { type: 'string', label: 'Title', default: '' },
            image: { type: 'image', label: 'Picture', default: { assetId: null, alt: '' } }
          },
          pageTeaser: { link: 'pageLink', title: 'title', image: 'image' },
          default: []
        } as PropSchema
      },
      parts: { root: { nodeId: 'root', label: 'Cards' } },
      build: (b) => b.el('root', 'section', { name: 'Cards' }, [])
    });
    // Every card shows its picture, a placeholder named by its words while it has none.
    design.tree!.nodes.each = { id: 'each', kind: 'repeat', list: { $prop: 'cards' }, children: ['pic'] } as GraphNode;
    design.tree!.nodes.pic = { id: 'pic', kind: 'image', image: { $item: 'image' } } as GraphNode;
    (design.tree!.nodes.root as { children: string[] }).children.push('each');
    const placed = applyOperations(s0, [{ type: 'node.insert', owner: { kind: 'page', id: s0.site.homePageId }, definitionId: design.id }]);
    const s = placed.state;
    const node = s.pages[s.site.homePageId].nodes[placed.results[0].nodeId as string] as InstanceNode;
    node.props.cards = [{ id: 'c1', pageLink: { type: 'page', target: about.id }, image: { assetId: null, alt: 'The kiln room card' } }];
    const ms = findContent(s, 'kiln room card');
    expect(ms.map((m) => [m.field.where, m.blocked ?? null])).toEqual([['Home', null]]);
    expect(ms[0].field.destination).toMatchObject({ kind: 'prop', prop: 'cards', itemId: 'c1', field: 'image', control: 'alt' });
    // Once the page has a sharing picture the card shows it, with the library's words for it, which are not the card's.
    const pic = imageOf(s, 0);
    s.assets.assets[pic].altSuggestion = 'The studio front window';
    s.pages[about.id].seo = { ...s.pages[about.id].seo, socialImage: pic };
    expect(findContent(s, 'front window')).toEqual([]);
  });

  it('leaves out an empty picture its markup shows only once one is chosen, and keeps one whose placeholder reads it', () => {
    const s = starter();
    const team = Object.values(pageAt(s, '/about/').nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && Array.isArray(n.props.people)
    )!;
    const hannah = (team.props.people as Array<Record<string, unknown>>).find((p) =>
      String((p.portrait as ImageValue | undefined)?.alt).includes('Hannah Wells')
    )!;
    // Team Grid shows a portrait only `{#if has(person.portrait)}`.
    hannah.portrait = { assetId: null, alt: 'Hannah at the kiln' };
    expect(findContent(s, 'Hannah at the kiln')).toEqual([]);
    // The hero shows an empty image as a placeholder named by its words.
    heroOf(s).props.image = { assetId: null, alt: HERO };
    expect(findContent(s, 'linen curtains').map(row)).toEqual([['Home', 'Image › Alt text', 'linen curtains', null]]);
  });

  it('leaves out a video’s poster, which no picture shows', () => {
    const s0 = starter();
    const s = applyOperations(s0, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: pageAt(s0, '/').id },
        componentId: 'media.video',
        props: { poster: { assetId: imageOf(s0, 1), alt: 'A still of the kiln firing' } }
      } as EditOperation
    ]).state;
    expect(findContent(s, 'kiln firing')).toEqual([]);
  });

  it('reads a loop’s item by the loop around the tag, and no tag in a comment', () => {
    const def = {
      source: [
        '<script>let { a, b, c } = $props();</script>',
        '{#each a as row}<p>{row.title}</p>{/each}',
        '{#each b as row}<SoImage image={row.photo} />{/each}',
        '<!-- <SoImage image={c} /> -->'
      ].join('\n')
    } as unknown as ComponentDefinition;
    const reads = soImageReads(def);
    expect([reads.has('b.photo'), reads.has('a.photo'), reads.has('c')]).toEqual([true, false, false]);
  });

  it('finds a theme hero’s picture its script shows under another name, and changes it (#6521)', () => {
    const s = starter();
    const hero = heroOf(s);
    const def = s.components[hero.definitionId];
    expect([def.owner, def.source?.includes('<SoImage {image}') || def.source?.includes('image={image}')]).toEqual(['theme', true]);
    // As Panorama hero is written: the picture that leads is one of two.
    def.source = def
      .source!.replace('</script>', '\tconst opening = $derived(so_eager && has(image2) ? image2 : image);\n</script>')
      .replace(/(<SoImage\s+)(?:\{image\}|image=\{image\})/, '$1image={opening}');
    expect(def.source).toContain('image={opening}');
    const ms = findContent(s, 'linen curtains');
    expect(ms.map(row)).toEqual([['Home', 'Image › Alt text', 'linen curtains', null]]);
    expect(ms[0].field.destination).toMatchObject({ kind: 'prop', nodeId: hero.id, prop: 'image', control: 'alt' });
    const { after } = replace(s, ms, 'wool drapes');
    expect((after.pages[pageAt(s, '/').id].nodes[hero.id] as InstanceNode).props.image).toMatchObject({
      alt: 'A bright living room with oak furniture and wool drapes'
    });
  });

  it.each<[string, string, string, string[]]>([
    ['either way a condition goes', 'const shown = $derived(has(a) ? a : b);', '<SoImage image={shown} />', ['a', 'b']],
    ['never what a condition asks about', 'const shown = $derived(has(a) && b);', '{#if has(c)}<SoImage image={shown} />{/if}', ['b']],
    ['a fallback', 'const shown = $derived(a ?? list[0]?.image);', '<SoImage image={shown} />', ['a', 'list.image']],
    ['a list given a default', '', '{#each list ?? [] as item (item.id)}<SoImage image={item.image} />{/each}', ['list.image']],
    [
      'a list filtered, and an item with its index',
      'const rows = $derived((Array.isArray(list) ? list : []).filter((r) => has(r.image)));',
      '{#each rows as row, i (row.id)}<SoImage image={i ? row.image : a} />{/each}',
      ['a', 'list.image']
    ],
    [
      'pictures gathered into one list',
      'const slides = $derived.by(() => { if (!has(a)) return []; return [a, ...list.filter((r) => has(b)).map((r) => r.image)]; });',
      '{#each slides as slide}<SoImage image={slide} />{/each}',
      ['a', 'list.image']
    ],
    [
      'objects the script makes',
      "const plates = $derived([{ id: 'a', image: a }, { id: 'b', image: b, hint: c }].filter((p) => has(p.image)));",
      '{#each plates as plate (plate.id)}<SoImage image={plate.image} />{/each}',
      ['a', 'b']
    ],
    [
      'items grouped a push at a time',
      `const days = $derived.by(() => {
        const runs = [];
        for (const item of list ?? []) {
          const row = { item, time: item.time };
          const last = runs.at(-1);
          if (last && last.day === item.day) last.items.push(row);
          else runs.push({ day: item.day, items: [row] });
        }
        return runs;
      });`,
      '{#each days as day (day.day)}{#each day.items as { item, time } (item.id)}{time}<SoImage image={item.image} />{/each}{/each}',
      ['list.image']
    ],
    [
      'a function, and a name the markup gives',
      "const picture = (item) => (kind === 'plan' ? item.plan : item.image);",
      '{#each list as item}{@const shown = picture(item)}<SoImage image={shown} />{/each}',
      ['list.image', 'list.plan']
    ],
    [
      'a snippet handed some of a list',
      '',
      '{#snippet faces(group, size = 1)}{#each group as one}<SoImage image={one.image} />{/each}{/snippet}{@render faces(list.slice(0, 2), 2)}',
      ['list.image']
    ],
    [
      'a copy, its words replaced or not, and not another picture written over it',
      'const quiet = (image) => ({ ...image, alt: "" });',
      '<SoImage image={quiet(a)} /><SoImage image={{ ...b, src: c.src }} />',
      ['a', 'c']
    ],
    [
      'the picture chosen with a press',
      'let chosen = $state(null);',
      '{#each list as item}<button onclick={() => (chosen = item)}>{item.name}</button>{/each}<SoImage image={chosen?.image} />',
      ['list.image']
    ],
    ['a list in brackets', '', '{#each (list ?? []) as item}<SoImage image={item.image} />{/each}', ['list.image']],
    [
      'a copy at another address',
      '',
      '<SoImage image={{ ...a, src: `${a.src}?v=1` }} /><SoImage image={{ ...b, src: b.src + c }} />',
      ['a', 'b']
    ],
    ['by name, code too deep to follow', `const sum = ${Array(6000).fill('1').join('+')};`, '<SoImage image={a} />', ['a']],
    ['a name each loop gives its own item', '', '{#each list as a}{a.name}{/each}<SoImage image={a} />', ['a']],
    ['a script written in TypeScript, by the names its tags write', 'const n: number = 1;', '<SoImage image={a} />', ['a']]
  ])('follows a picture to its field: %s', (_what, script, markup, fields) => {
    const source = `<script>\nimport { has } from '../runtime/util.js';\nlet { a, b, c, list = [], kind } = $props();\n${script}\n</script>\n${markup}`;
    const reads = soImageReads({ source } as unknown as ComponentDefinition);
    expect([...reads.keys()].sort()).toEqual(fields);
  });

  it('reads which of a theme section’s images its markup hands to a picture, and leaves a video’s poster out', () => {
    const theme = findTheme('foundation')!;
    const reads = (id: string) => soImageReads(theme.components.find((c) => c.componentId === id) as unknown as ComponentDefinition);
    expect(reads('hero.split').has('image')).toBe(true);
    expect(reads('shell.header').has('logo')).toBe(true);
    expect([reads('features.bento').has('featured.image'), reads('features.bento').has('items.image')]).toEqual([true, true]);
    expect(reads('media.gallery').has('images.image')).toBe(true);
    expect(reads('team.grid').has('people.portrait')).toBe(true);
    expect(reads('media.video').has('poster')).toBe(false);
  });
});

/** A Posts collection with a Photo field, and a post whose featured image takes the library's suggested alt text. */
function withPost(): ProjectState {
  const s = starter();
  const body: RichText = [
    { type: 'p', spans: [{ text: 'A first paragraph about linen.' }] },
    { type: 'image', assetId: imageOf(s, 1), alt: 'Linen samples on the studio table', caption: 'Samples' },
    { type: 'p', spans: [{ text: 'More about linen.' }] },
    { type: 'image', assetId: imageOf(s, 2), alt: 'Linen curtains in the kitchen' }
  ];
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'posts', name: 'Posts', fields: { photo: { type: 'image', label: 'Photo' } } },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_linen',
      title: 'Choosing fabrics',
      draft: false,
      publishedAt: '2026-01-02',
      featuredImage: imageOf(s, 0),
      body,
      values: { photo: { assetId: imageOf(s, 2), alt: 'A linen swatch book' } }
    }
  ]).state;
}

describe('finding alt text in entries', () => {
  it('finds a post’s featured image (the library’s suggestion it publishes), its photo field and its pictures', () => {
    const s = withPost();
    const ms = findContent(s, 'linen').filter((m) => m.field.alt);
    expect(ms.map(row)).toEqual([
      ['Home', 'Image › Alt text', 'linen', null],
      ['Choosing fabrics', 'Photo › Alt text', 'linen', null],
      ['Choosing fabrics', 'Featured image › Alt text', 'linen', null],
      ['Choosing fabrics', 'Picture 1 in the text › Alt text', 'Linen', null],
      ['Choosing fabrics', 'Picture 2 in the text › Alt text', 'Linen', null]
    ]);
    const at = (label: string) => entryTarget(s, ms.find((m) => m.field.label === label)!.field);
    expect(at('Featured image › Alt text')).toEqual({ collectionId: 'posts', entryId: 'en_linen', field: 'featuredImageAlt' });
    expect(at('Picture 2 in the text › Alt text')).toEqual({ collectionId: 'posts', entryId: 'en_linen', field: 'body', picture: 2 });
    expect(at('Photo › Alt text')).toEqual({ collectionId: 'posts', entryId: 'en_linen', field: 'body', valueName: 'photo' });
  });

  it('replaces the text’s words and its pictures’ alt text in one edit, every picture kept in its place', () => {
    const s = withPost();
    const library = structuredClone(s.assets.assets);
    const { plan, after } = replace(s, findContent(s, 'linen', { matchCase: false }), 'wool');
    const edits = plan.operations.filter((o) => o.type === 'entry.update');
    expect(edits).toHaveLength(1);
    const entry = after.collections.posts.entries.en_linen;
    expect(entry.body).toEqual([
      { type: 'p', spans: [{ text: 'A first paragraph about wool.' }] },
      { type: 'image', assetId: imageOf(s, 1), alt: 'wool samples on the studio table', caption: 'Samples' },
      { type: 'p', spans: [{ text: 'More about wool.' }] },
      { type: 'image', assetId: imageOf(s, 2), alt: 'wool curtains in the kitchen' }
    ]);
    // The featured image now says its own words; the library keeps its suggestion for every other use.
    expect(entry.featuredImageAlt).toBe('A bright living room with oak furniture and wool curtains');
    expect(entry.values.photo).toEqual({ assetId: imageOf(s, 2), alt: 'A wool swatch book' });
    expect(after.assets.assets).toEqual(library);
    expect(findContent(after, 'linen')).toEqual([]);
  });

  it('holds a synced post’s pictures, changed only at their source', () => {
    const s = structuredClone(withPost());
    s.collections.posts.settings.sourceId = 'airtable';
    const held = findContent(s, 'linen').filter((m) => m.field.entry);
    expect(held.filter((m) => m.field.alt).map((m) => m.field.label)).toEqual([
      'Photo › Alt text',
      'Featured image › Alt text',
      'Picture 1 in the text › Alt text',
      'Picture 2 in the text › Alt text'
    ]);
    expect(held.every((m) => m.blocked?.includes('synced'))).toBe(true);
  });

  it('changes one picture of a post’s text alone, the rest of the text as it was', () => {
    const s = withPost();
    const was = structuredClone(s.collections.posts.entries.en_linen.body);
    const { plan, after } = replace(
      s,
      findContent(s, 'kitchen').filter((m) => m.field.entry),
      'bedroom'
    );
    expect(plan.operations.map((o) => o.type)).toEqual(['entry.update']);
    expect(after.collections.posts.entries.en_linen.body).toEqual([
      ...was.slice(0, 3),
      { type: 'image', assetId: imageOf(s, 2), alt: 'Linen curtains in the bedroom' }
    ]);
  });

  it('changes nothing for a replacement that only respaces the words, so a featured image keeps following the library', () => {
    const s = withPost();
    const featured = findContent(s, 'furniture').filter((m) => m.field.entry);
    expect(featured.map((m) => m.field.label)).toEqual(['Featured image › Alt text']);
    const picture = findContent(s, 'samples').filter((m) => m.field.alt && m.field.entry);
    expect(picture.map((m) => m.field.label)).toEqual(['Picture 1 in the text › Alt text']);
    for (const [ms, respaced] of [
      [featured, '  furniture '],
      [picture, ' samples  ']
    ] as const) {
      const plan = planReplace(s, [...ms], respaced);
      expect(plan.error).toBeUndefined();
      expect(plan.operations).toEqual([]);
      expect(plan.changes).toEqual([]);
    }
    expect(s.collections.posts.entries.en_linen.featuredImageAlt).toBeUndefined();
  });

  it('finds a picture field’s library suggestion while it has no words of its own', () => {
    const s = withPost();
    const id = imageOf(s, 2);
    s.assets.assets[id].altSuggestion = 'A swatch book of oatmeal linen';
    s.collections.posts.entries.en_linen.values.photo = { assetId: id, alt: '' };
    expect(findContent(s, 'oatmeal').map(row)).toEqual([['Choosing fabrics', 'Photo › Alt text', 'oatmeal', null]]);
  });
});

describe('what replacing alt text keeps safe', () => {
  it('refuses to leave an image without alt text, or with more than it holds', () => {
    const s = starter();
    expect(planReplace(s, findContent(s, HERO), '').error).toBe(
      'Replacing would leave Image on Home without alt text. Use other words, or leave that match out.'
    );
    expect(planReplace(s, findContent(s, HERO), 'x'.repeat(301)).error).toMatch(/longer than 300 characters/);
    expect(planReplace(s, findContent(s, HERO), 'x'.repeat(300)).error).toBeUndefined();
  });
});

describe('replacing alt text in a session', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('changes an image’s alt text and a page’s words in one step that undoes as one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-find-alt-'));
    dirs.push(dir);
    const seeded = starter();
    const about = pageAt(seeded, '/about/');
    about.nodes.n_linen = { id: 'n_linen', kind: 'text', tag: 'p', text: 'We love linen curtains.' } as GraphNode;
    about.rootIds.push('n_linen');
    const session = await ProjectSession.create(dir, seeded);
    const keep = (st: ProjectState) => JSON.parse(JSON.stringify({ pages: st.pages }));
    const before = keep(session.state);
    const plan = planReplace(session.state, findContent(session.state, 'linen curtains'), 'wool drapes');
    expect(plan.error).toBeUndefined();
    expect(plan.operations.map((o) => o.type)).toEqual(['instance.setProp', 'node.setContent']);
    const r = await session.apply(
      { operations: plan.operations, expectedRevision: session.revision },
      { label: 'Replace “linen curtains”' }
    );
    expect(r.ok).toBe(true);
    expect(findContent(session.state, 'linen curtains')).toEqual([]);
    await session.undo();
    expect(keep(session.state)).toEqual(before);
  });
});
