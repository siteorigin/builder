/**
 * Find and Replace reads the alternative text of the site's images (#4140): on pages, in the shared header and footer,
 * in collection layouts and in entries' pictures. A match is labelled as alt text, opens at the image's description,
 * and a replacement changes only the words, in the same undoable batch as the rest.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, GraphNode, ImageValue, InstanceNode, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { soImageReads } from '@generator/checks';
import { contentFields, entryTarget, findContent, planReplace, type ContentMatch } from '@shared/find-content';
import { ProjectSession } from '../../src/main/project/session';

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
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((m) => m.blocked?.includes('synced'))).toBe(true);
  });
});

describe('what replacing alt text keeps safe', () => {
  it('refuses to leave an image without alt text, or with more than it holds', () => {
    const s = starter();
    expect(planReplace(s, findContent(s, HERO), '').error).toBe(
      'Replacing would leave Image on Home without alt text. Use other words, or leave that match out.'
    );
    expect(planReplace(s, findContent(s, 'linen curtains'), 'x'.repeat(300)).error).toMatch(/longer than 300 characters/);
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
