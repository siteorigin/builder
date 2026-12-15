/**
 * The alt text list (#4143): every image the site shows, with what it says to a screen reader, decorative ones and
 * those without words included, grouped by where it is; narrowed to those with none; and one image's words changed
 * from the list as one undoable edit that keeps the picture and every other field.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, ImageValue, InstanceNode, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contentFields, planAltText } from '@shared/find-content';
import { copyEditorOperationProblem } from '@shared/live/copy-editor';
import { altGroups, altName, altPlace, altRows, THEME_HELD, type AltRow } from '../../src/renderer/src/lib/alt-text-list';

const HERO = 'A bright living room with oak furniture and linen curtains';
const starter = () => createStarterState('business', 'Test Studio', true);
const pageAt = (s: ProjectState, route: string) => s.site.pageOrder.map((id) => s.pages[id]).find((p) => p.route === route)!;
const heroOf = (s: ProjectState) =>
  Object.values(pageAt(s, '/').nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && (n.props.image as ImageValue | undefined)?.alt === HERO
  )!;
const imageOf = (s: ProjectState, n: number) => Object.values(s.assets.assets).filter((a) => a.kind === 'image')[n].id;
/** The home hero's row, by the hero's ID (its words change in some tests). */
const heroRow = (s: ProjectState, id: string, rows = altRows(s)) => rows.find((r) => r.field.nodeId === id && r.label === 'Image')!;
const brief = (r: AltRow) => [r.field.where, r.label, r.status, r.words];

function withPost(): ProjectState {
  const s = starter();
  const body: RichText = [
    { type: 'p', spans: [{ text: 'A first paragraph about linen.' }] },
    { type: 'image', assetId: imageOf(s, 1), alt: '' },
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
      featuredImageDecorative: true,
      body,
      values: { photo: { assetId: imageOf(s, 2), alt: '' } }
    }
  ]).state;
}

describe('listing every image’s alt text', () => {
  it('lists the Business starter’s sample words with their picture, page and field, and nothing without a picture', () => {
    const s = starter();
    const rows = altRows(s);
    const hero = heroRow(s, heroOf(s).id, rows);
    expect(brief(hero)).toEqual(['Home', 'Image', 'described', HERO]);
    expect(hero.assetId).toBe((heroOf(s).props.image as ImageValue).assetId);
    expect(hero.held).toBeUndefined();
    expect(rows.every((r) => typeof r.assetId === 'string' && Object.hasOwn(s.assets.assets, r.assetId))).toBe(true);
    // Every image Find reads is here, and the keys tell each one apart.
    const found = contentFields(s).filter((f) => f.alt);
    expect(rows.map((r) => r.key)).toEqual(expect.arrayContaining(found.map((f) => f.key)));
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it('keeps a decorative image and one without words, which Find leaves out, and says which each is', () => {
    const s = starter();
    const hero = heroOf(s);
    const image = hero.props.image as ImageValue;
    hero.props.image = { ...image, decorative: true };
    expect(brief(heroRow(s, hero.id))).toEqual(['Home', 'Image', 'decorative', HERO]);
    hero.props.image = { ...image, alt: '   ' };
    expect(brief(heroRow(s, hero.id))).toEqual(['Home', 'Image', 'none', '']);
    // Find itself is as it was: neither says anything to search.
    expect(contentFields(s).filter((f) => f.alt && f.nodeId === hero.id)).toEqual([]);
    // An image with no picture chosen shows a placeholder, whose sample words are never read out: not listed.
    hero.props.image = { assetId: null, alt: 'Sample photo' };
    expect(heroRow(s, hero.id)).toBeUndefined();
  });

  it('narrows to the images with no alt text, grouped by where they are in the site’s order', () => {
    const s = starter();
    const about = pageAt(s, '/about/');
    about.nodes.n_pic = { id: 'n_pic', kind: 'image', image: { assetId: imageOf(s, 0), alt: '' } } as GraphNode;
    about.rootIds.push('n_pic');
    const hero = heroOf(s);
    hero.props.image = { ...(hero.props.image as ImageValue), alt: '' };
    const groups = altGroups(altRows(s), true);
    expect(groups.map((g) => [g.where, g.reach, g.rows.map((r) => r.label)])).toEqual([
      ['Home', 'This page only', ['Image']],
      ['About', 'This page only', ['Image']]
    ]);
    expect(altGroups(altRows(s)).flatMap((g) => g.rows).length).toBe(altRows(s).length);
  });

  it('lists a hero’s picture its script shows under another name, and flags it without words (#6521)', () => {
    const s = starter();
    const hero = heroOf(s);
    const def = s.components[hero.definitionId];
    def.source = def
      .source!.replace('</script>', '\tconst opening = $derived(so_eager && has(image2) ? image2 : image);\n</script>')
      .replace(/(<SoImage\s+)(?:\{image\}|image=\{image\})/, '$1image={opening}');
    expect(def.source).toContain('image={opening}');
    expect(brief(heroRow(s, hero.id))).toEqual(['Home', 'Image', 'described', HERO]);
    hero.props.image = { ...(hero.props.image as ImageValue), alt: '' };
    expect(altGroups(altRows(s), true).map((g) => [g.where, g.rows.map((r) => [r.label, r.held])])).toEqual([
      ['Home', [['Image', undefined]]]
    ]);
  });

  it('lists the shared header’s logo once for every page, decorative beside the site’s name', () => {
    const s = starter();
    const header = Object.values(s.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
    header.props.logo = { assetId: imageOf(s, 0), alt: 'Test Studio monogram' };
    header.props.showSiteName = false;
    const logo = () => altRows(s).filter((r) => r.field.owner.kind === 'shell');
    expect(logo().map(brief)).toEqual([['Header', 'Logo', 'described', 'Test Studio monogram']]);
    expect(altGroups(logo())[0].reach).toMatch(/^Shared header on \d+ pages$/);
    header.props.showSiteName = true;
    expect(logo().map(brief)).toEqual([['Header', 'Logo', 'decorative', 'Test Studio monogram']]);
    // Find still leaves it out: its words are never read beside the name.
    expect(contentFields(s).filter((f) => f.alt && f.owner.kind === 'shell')).toEqual([]);
  });

  it('lists an image in a collection’s layout', () => {
    const s = applyOperations(starter(), [{ type: 'collection.create', collectionId: 'posts', name: 'Posts' }]).state;
    const template = s.collections.posts.settings.template!;
    template.nodes.n_band = { id: 'n_band', kind: 'image', image: { assetId: imageOf(s, 1), alt: '' } } as GraphNode;
    template.rootIds.push('n_band');
    const rows = altRows(s).filter((r) => r.field.owner.kind === 'template');
    expect(rows.map(brief)).toEqual([['Posts layout', 'Image', 'none', '']]);
    expect(altGroups(rows)[0].reach).toBe('Every entry’s page');
  });

  it('lists an entry’s featured image, picture field and pictures in its text, decorative and empty ones too', () => {
    const s = withPost();
    // A picture field without words of its own says the library's suggestion for its picture, as the site publishes it.
    const suggested = s.assets.assets[imageOf(s, 2)].altSuggestion!;
    expect(suggested).toBeTruthy();
    expect(brief(altRows(s).find((r) => r.label === 'Photo')!)).toEqual(['Choosing fabrics', 'Photo', 'described', suggested.trim()]);
    delete s.assets.assets[imageOf(s, 2)].altSuggestion;
    const rows = altRows(s).filter((r) => r.field.entry);
    expect(rows.map(brief)).toEqual([
      ['Choosing fabrics', 'Photo', 'none', ''],
      ['Choosing fabrics', 'Featured image', 'decorative', ''],
      ['Choosing fabrics', 'Picture 1 in the text', 'none', ''],
      ['Choosing fabrics', 'Picture 2 in the text', 'described', 'Linen curtains in the kitchen']
    ]);
    expect(rows.map((r) => r.assetId)).toEqual([imageOf(s, 2), imageOf(s, 0), imageOf(s, 1), imageOf(s, 2)]);
    expect(altGroups(rows)[0].reach).toBe('Posts entry');
    // Not decorative and without words of its own, the featured image reads the library's, as the site does.
    s.assets.assets[imageOf(s, 0)].altSuggestion = 'Folded linen';
    Object.assign(s.collections.posts.entries.en_linen, { featuredImageDecorative: false });
    expect(altRows(s).find((r) => r.label === 'Featured image')?.words).toBe('Folded linen');
    // Described, the featured image reads its words.
    Object.assign(s.collections.posts.entries.en_linen, { featuredImageDecorative: false, featuredImageAlt: 'Linen on a rail' });
    expect(brief(altRows(s).find((r) => r.label === 'Featured image')!)).toEqual([
      'Choosing fabrics',
      'Featured image',
      'described',
      'Linen on a rail'
    ]);
  });

  it('lists a gallery’s photos and a list row’s picture, changed in the entry’s field, and opened there', () => {
    const s = applyOperations(starter(), [
      {
        type: 'collection.create',
        collectionId: 'work',
        name: 'Work',
        fields: {
          shots: { type: 'gallery', label: 'Shots', default: [] },
          steps: { type: 'list', label: 'Steps', itemLabel: 'Step', fields: { photo: { type: 'image', label: 'Photo' } }, default: [] }
        }
      }
    ]).state;
    const [a, b] = [imageOf(s, 0), imageOf(s, 1)];
    for (const id of [a, b]) delete s.assets.assets[id].altSuggestion;
    s.collections.work.entries.en_job = {
      id: 'en_job',
      title: 'Kitchen refit',
      slug: 'kitchen-refit',
      draft: false,
      values: {
        shots: [
          { id: 'g1', image: { assetId: a, alt: 'The finished kitchen' }, caption: '' },
          { id: 'g2', image: { assetId: b, alt: '' }, caption: '' }
        ],
        // A second row with the first one's ID is left out, as the writer and the site leave it out.
        steps: [
          { id: 's1', photo: { assetId: b, alt: '' } },
          { id: 's1', photo: { assetId: a, alt: 'A repeat' } },
          { id: 's2', photo: { assetId: a, alt: 'A second step' } }
        ]
      }
    } as unknown as (typeof s.collections.work.entries)[string];
    const rows = altRows(s).filter((r) => r.field.entry?.collectionId === 'work');
    expect(rows.map(brief)).toEqual([
      ['Kitchen refit', 'Shots › Photo 1', 'described', 'The finished kitchen'],
      ['Kitchen refit', 'Shots › Photo 2', 'none', ''],
      ['Kitchen refit', 'Steps › Step 1 › Photo', 'none', ''],
      ['Kitchen refit', 'Steps › Step 2 › Photo', 'described', 'A second step']
    ]);
    expect(rows.map((r) => r.held)).toEqual([
      'A gallery photo: change its alt text in the entry’s gallery.',
      'A gallery photo: change its alt text in the entry’s gallery.',
      'In a list row: change its alt text in the entry’s list.',
      'In a list row: change its alt text in the entry’s list.'
    ]);
    expect(rows.map((r) => r.field.entry?.valueName)).toEqual(['shots', 'shots', 'steps', 'steps']);
    expect(new Set(rows.map((r) => r.key)).size).toBe(4);
    expect(planAltText(s, rows[1].field, 'A tiled splashback').operations).toEqual([]);
    // Find is as it was: none of them.
    expect(contentFields(s).filter((f) => f.entry?.collectionId === 'work' && f.alt)).toEqual([]);
  });

  it('says why a theme section’s own image can’t be changed here, as the Assets panel does', () => {
    const s = starter();
    // A theme section whose design is a tree with a picture fixed in it, placed on the home page.
    s.components.c_fixed = {
      schemaVersion: 1,
      id: 'c_fixed',
      componentId: 'c_fixed',
      contractVersion: 1,
      kind: 'managed',
      owner: 'theme',
      name: 'Fixed band',
      description: '',
      category: 'content',
      tags: [],
      properties: {},
      parts: {},
      tree: {
        nodes: { n_fixed: { id: 'n_fixed', kind: 'image', image: { assetId: imageOf(s, 1), alt: 'A fixed photo' } } as GraphNode },
        rootIds: ['n_fixed']
      }
    } as unknown as ComponentDefinition;
    const home = pageAt(s, '/');
    home.nodes.n_place = { id: 'n_place', kind: 'instance', definitionId: 'c_fixed', props: {} } as unknown as GraphNode;
    home.rootIds.push('n_place');
    const placed = { id: 'n_place' };
    const rows = altRows(s).filter((r) => !r.field.source && !r.field.entry);
    expect(rows.filter((r) => r.field.nodeId === placed.id && r.held === THEME_HELD).map((r) => r.words)).toContain('A fixed photo');
    // The project's own design is opened to change it: held, but not as a theme's.
    s.components.c_fixed.owner = 'project';
    const own = altRows(s).find((r) => r.field.nodeId === placed.id && r.words === 'A fixed photo')!;
    expect(own.held).toBeTruthy();
    expect(own.held).not.toBe(THEME_HELD);
    s.components.c_fixed.owner = 'theme';
    for (const r of rows) {
      const tree = r.field.owner.kind === 'page' ? s.pages[r.field.owner.id] : undefined;
      const node = tree?.nodes[r.field.nodeId];
      if (node?.kind === 'instance' && s.components[node.definitionId]?.owner === 'theme') expect(r.held).toBe(THEME_HELD);
      else expect(r.held).toBeTruthy();
    }
  });

  it('holds a synced entry’s pictures, changed at their source', () => {
    const s = withPost();
    s.collections.posts.settings.sourceId = 'airtable';
    const rows = altRows(s).filter((r) => r.field.entry);
    expect(rows.length).toBe(4);
    expect(rows.every((r) => r.held?.includes('synced'))).toBe(true);
  });
});

describe('changing one image’s alt text from the list', () => {
  const apply = (s: ProjectState, r: AltRow, words: string) => {
    const plan = planAltText(s, r.field, words);
    expect(plan.error).toBeUndefined();
    return { plan, after: applyOperations(s, plan.operations).state };
  };

  it('describes an image that had no words, its picture and every other field kept', () => {
    const s = starter();
    const hero = heroOf(s);
    hero.props.image = { ...(hero.props.image as ImageValue), alt: '' };
    const was = structuredClone(hero.props);
    const { plan, after } = apply(s, heroRow(s, hero.id), '  A sunlit studio with oak shelves ');
    expect(plan.operations).toEqual([
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: pageAt(s, '/').id },
        nodeId: hero.id,
        prop: 'image',
        value: { ...(was.image as ImageValue), alt: 'A sunlit studio with oak shelves' }
      }
    ]);
    const now = after.pages[pageAt(s, '/').id].nodes[hero.id] as InstanceNode;
    expect({ ...now.props, image: was.image }).toEqual(was);
    expect(brief(heroRow(after, hero.id))).toEqual(['Home', 'Image', 'described', 'A sunlit studio with oak shelves']);
  });

  it('replaces the starter’s sample words whole', () => {
    const s = starter();
    const id = heroOf(s).id;
    const { after } = apply(s, heroRow(s, id), 'Our Leeds workshop');
    expect(heroRow(after, id).words).toBe('Our Leeds workshop');
  });

  it('changes an entry’s picture field and one picture of its text alone', () => {
    const s = withPost();
    const rows = altRows(s).filter((r) => r.field.entry);
    const photo = apply(s, rows[0], 'A swatch book').after;
    expect(photo.collections.posts.entries.en_linen.values.photo).toEqual({ assetId: imageOf(s, 2), alt: 'A swatch book' });
    const was = structuredClone(s.collections.posts.entries.en_linen.body);
    const picture = apply(s, rows[2], 'Linen samples on the studio table').after;
    expect(picture.collections.posts.entries.en_linen.body).toEqual([
      was[0],
      { ...(was[1] as object), alt: 'Linen samples on the studio table' },
      ...was.slice(2)
    ]);
    // The second picture is the fourth block: changed alone, by its place among the blocks.
    const second = apply(s, rows[3], 'Curtains drawn at dusk');
    expect(second.plan.operations).toEqual([
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_linen', bodyPicture: { block: 3, alt: 'Curtains drawn at dusk' } }
    ]);
    expect(second.after.collections.posts.entries.en_linen.body).toEqual([
      ...was.slice(0, 3),
      { ...(was[3] as object), alt: 'Curtains drawn at dusk' }
    ]);
  });

  it('holds the pictures of text with a damaged block, saying why, and gives a copy editor the whole text to change', () => {
    const s = withPost();
    (s.collections.posts.entries.en_linen.body as unknown[]).splice(2, 0, null);
    const rows = altRows(s).filter((r) => r.label.startsWith('Picture'));
    expect(rows.map((r) => r.label)).toEqual(['Picture 1 in the text', 'Picture 2 in the text']);
    expect(rows[1].held).toBeTruthy();
    const damaged = planAltText(s, rows[1].field, 'Curtains drawn at dusk');
    expect(damaged.operations).toEqual([]);
    expect(damaged.error).toBe(rows[1].held);
    // Listed for a copy editor too, held the same way.
    expect(altRows(s, { wholeText: true }).filter((r) => r.label.startsWith('Picture') && r.held)).toHaveLength(2);
    // A block that is an object but can't be read again is said as damage when saving, never as an internal error.
    const odd = withPost();
    (odd.collections.posts.entries.en_linen.body as unknown[])[0] = { type: 'p', spans: null };
    const oddRow = altRows(odd).find((r) => r.label === 'Picture 2 in the text')!;
    const refused = planAltText(odd, oddRow.field, 'Curtains drawn at dusk');
    expect(refused.operations).toEqual([]);
    expect(refused.error).not.toMatch(/Cannot read properties|undefined|null/);
    // One picture alone also says whether it is decorative, which is not a copy editor's to say (#2786): theirs is
    // changed with the text, as Find changes it.
    const clean = withPost();
    const alone = altRows(clean).find((r) => r.label === 'Picture 2 in the text')!;
    expect(copyEditorOperationProblem(planAltText(clean, alone.field, 'Curtains drawn at dusk').operations[0])).toBeTruthy();
    const whole = altRows(clean, { wholeText: true }).find((r) => r.label === 'Picture 2 in the text')!;
    const plan = planAltText(clean, whole.field, 'Curtains drawn at dusk');
    expect(plan.operations.map((op) => copyEditorOperationProblem(op))).toEqual([null]);
    const body = clean.collections.posts.entries.en_linen.body as RichText;
    expect(applyOperations(clean, plan.operations).state.collections.posts.entries.en_linen.body).toEqual([
      ...body.slice(0, 3),
      { ...(body[3] as object), alt: 'Curtains drawn at dusk' }
    ]);
  });

  it('changes a picture in text Find holds, every other block exactly as stored', () => {
    const s = withPost();
    // Two runs of one formatting, which the writer would join: Find holds the text, since writing it back joins them.
    const body = s.collections.posts.entries.en_linen.body as RichText;
    body[0] = { type: 'p', spans: [{ text: 'A first ' }, { text: 'paragraph.' }] };
    const found = contentFields(s).find((f) => f.entry?.field === 'pictureAlt' && f.alt?.picture === 2)!;
    expect(found.entry?.problem).toBeTruthy();
    const row = altRows(s).find((r) => r.label === 'Picture 2 in the text')!;
    expect(row.held).toBeUndefined();
    const { after } = apply(s, row, 'Curtains drawn at dusk');
    expect(after.collections.posts.entries.en_linen.body).toEqual([
      ...body.slice(0, 3),
      { ...(body[3] as object), alt: 'Curtains drawn at dusk' }
    ]);
  });

  it('changes nothing for the words it already has', () => {
    const s = starter();
    const hero = heroOf(s);
    const plan = planAltText(s, heroRow(s, hero.id).field, ` ${HERO} `);
    expect(plan.error).toBeUndefined();
    expect(plan.operations).toEqual([]);
    // Stored with spaces around them, the words shown are the same: still nothing to change.
    hero.props.image = { ...(hero.props.image as ImageValue), alt: `  ${HERO} ` };
    const same = planAltText(s, heroRow(s, hero.id).field, HERO);
    expect(same.error).toBeUndefined();
    expect(same.operations).toEqual([]);
    expect(planAltText(s, heroRow(s, hero.id).field, `${HERO} again`).operations).toHaveLength(1);
  });

  it('refuses no words, too many, a decorative image and one it can’t change, saying why', () => {
    const s = withPost();
    const hero = heroRow(s, heroOf(s).id);
    expect(planAltText(s, hero.field, '   ').error).toBe('Write what the picture shows, or open it to mark it decorative.');
    expect(planAltText(s, hero.field, 'x'.repeat(301)).error).toBe('Alt text can be up to 300 characters long.');
    const longest = planAltText(s, hero.field, 'x'.repeat(300));
    expect(longest.error).toBeUndefined();
    expect(longest.operations).toHaveLength(1);
    expect(heroRow(applyOperations(s, longest.operations).state, hero.field.nodeId).words).toBe('x'.repeat(300));
    const featured = altRows(s).find((r) => r.label === 'Featured image')!;
    expect(planAltText(s, featured.field, 'A living room').error).toBe(
      'A decorative image has no alt text. Open it to describe it instead.'
    );
    s.collections.posts.settings.sourceId = 'airtable';
    const synced = altRows(s).find((r) => r.label === 'Photo')!;
    const plan = planAltText(s, synced.field, 'A swatch book');
    expect(plan.operations).toEqual([]);
    expect(plan.error).toBe(synced.held);
  });
});

describe('each image’s place, for describing it (#5908)', () => {
  /** The Business starter's rows whose field sits in a list row (a gallery's photos, a team's portraits). */
  const listRows = (s: ProjectState) => altRows(s).filter((r) => r.field.source?.kind === 'prop' && r.field.source.itemId);
  const itemOf = (s: ProjectState, r: AltRow) => {
    const node = Object.values(s.pages).find((p) => Object.hasOwn(p.nodes, r.field.nodeId))!.nodes[r.field.nodeId] as InstanceNode;
    const src = r.field.source as { prop: string; itemId: string };
    return { node, item: (node.props[src.prop] as Array<Record<string, unknown>>).find((x) => x.id === src.itemId)! };
  };

  it('names a list row’s picture by its row, with what the page shows beside it, its section’s heading and its neighbours', () => {
    const s = starter();
    const rows = altRows(s);
    const r = listRows(s).find((x) => typeof itemOf(s, x).item.caption === 'string')!;
    const { node, item } = itemOf(s, r);
    const place = altPlace(s, r, rows);
    // "Images › Kitchen, Millbrook › Image": the row's name, not the field's.
    expect(place.name).toBe(r.label.split(' › ').at(-2));
    expect(place.caption).toBe((item.caption as string).trim());
    if (typeof node.props.heading === 'string' && node.props.heading.trim()) expect(place.heading).toBe(node.props.heading.trim());
    // Every picture in the same list, in the page's order, this one among them.
    expect(place.neighbours.map((n) => n.field.nodeId)).toEqual(place.neighbours.map(() => r.field.nodeId));
    expect(place.neighbours.some((n) => n.key === r.key)).toBe(true);
    expect(place.neighbours.length).toBe((node.props[(r.field.source as { prop: string }).prop] as unknown[]).length);
  });

  it('says a person’s name and role beside their portrait', () => {
    const s = starter();
    const r = listRows(s).find((x) => typeof itemOf(s, x).item.role === 'string' && typeof itemOf(s, x).item.name === 'string')!;
    const { item } = itemOf(s, r);
    expect(altPlace(s, r, altRows(s)).caption).toBe(`${(item.name as string).trim()}, ${(item.role as string).trim()}`);
  });

  it('names an image that is not in a list by its library picture, and finds the same picture used elsewhere', () => {
    const s = starter();
    const hero = heroOf(s);
    const asset = (hero.props.image as ImageValue).assetId!;
    const home = pageAt(s, '/');
    home.nodes.n_again = { id: 'n_again', kind: 'image', image: { assetId: asset, alt: '' } } as GraphNode;
    home.rootIds.push('n_again');
    const rows = altRows(s);
    const r = heroRow(s, hero.id, rows);
    expect(altName(s, r)).toBe(s.assets.assets[asset].name);
    const place = altPlace(s, r, rows);
    expect(place.others.map((o) => o.field.nodeId)).toEqual(['n_again']);
    expect(place.caption).toBeUndefined();
  });

  it('keeps an image described in this review among those with no alt text, to be checked', () => {
    const s = starter();
    const r = heroRow(s, heroOf(s).id);
    expect(r.status).toBe('described');
    expect(altGroups(altRows(s), true).flatMap((g) => g.rows.map((x) => x.key))).not.toContain(r.key);
    expect(altGroups(altRows(s), true, new Set([r.key])).flatMap((g) => g.rows.map((x) => x.key))).toContain(r.key);
  });
});
