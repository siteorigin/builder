/**
 * The alt text list (#4143): every image the site shows, with what it says to a screen reader, decorative ones and
 * those without words included, grouped by where it is; narrowed to those with none; and one image's words changed
 * from the list as one undoable edit that keeps the picture and every other field.
 */
import { describe, expect, it } from 'vitest';
import type { GraphNode, ImageValue, InstanceNode, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contentFields, planAltText } from '@shared/find-content';
import { altGroups, altRows, THEME_HELD, type AltRow } from '../../src/renderer/src/lib/alt-text-list';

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
    expect(rows.every((r) => typeof r.assetId === 'string' && r.assetId)).toBe(true);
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
  });

  it('says why a theme section’s own image can’t be changed here, as the Assets panel does', () => {
    const s = starter();
    const rows = altRows(s).filter((r) => !r.field.source && !r.field.entry);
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
  });

  it('changes nothing for the words it already has', () => {
    const s = starter();
    const plan = planAltText(s, heroRow(s, heroOf(s).id).field, ` ${HERO} `);
    expect(plan.error).toBeUndefined();
    expect(plan.operations).toEqual([]);
  });

  it('refuses no words, too many, a decorative image and one it can’t change, saying why', () => {
    const s = withPost();
    const hero = heroRow(s, heroOf(s).id);
    expect(planAltText(s, hero.field, '   ').error).toBe('Write what the picture shows, or open it to mark it decorative.');
    expect(planAltText(s, hero.field, 'x'.repeat(301)).error).toBe('Alt text can be up to 300 characters long.');
    expect(planAltText(s, hero.field, 'x'.repeat(300)).error).toBeUndefined();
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
