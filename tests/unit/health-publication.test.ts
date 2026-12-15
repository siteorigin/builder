/**
 * What Project health says about the published website before an export does (#1633): links on it to drafts, which
 * stop the website export; the starter's sample contact details still on it, which the Export dialog reviews; and
 * images it shows as empty placeholder boxes. The status bar counts all three with the rest of the project's findings.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, diagnosticKey, stopsExportOnly, validateState, type Diagnostic } from '@pipeline/validate';
import { isSampleFinding } from '@pipeline/sample-content';
import { describeDraftLink, publicationPlan, unfilledImages } from '@generator/checks';
import { draftLinksStop } from '../../src/main/export';
import { destinationForDiagnostic, diagnosticTarget } from '../../src/renderer/src/lib/destinations';
import { healthNotes } from '@shared/export-summary';
import { sampleContactMatches } from '@shared/find-content';
import { healthDiagnostics, sampleDiagnostics, sampleGroups, sampleKeyOf } from '../../src/renderer/src/lib/sample-review';
import { P, item, prop } from '@catalogue/dsl';
import { projectDesign, type DesignSpec } from './fixtures/packs';
import { SPLIT_HERO, TEAM } from './fixtures/image-drop-designs';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const of = (s: ProjectState, code: string) => validateState(s).filter((d) => d.code === code);

/** A business site with a draft page Soon and a blog: a published post, and a draft one. */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', true),
    { type: 'site.update', baseUrl: 'https://example.com' },
    { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' },
    { type: 'page.update', pageId: 'pg_soon', draft: true },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter workshop',
      publishedAt: '2026-01-12',
      draft: false,
      body: ['Bring an apron.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_secret',
      title: 'Secret plans',
      publishedAt: '2026-04-01',
      body: ['Not yet.']
    }
  );
}

/** A Call to action banner at the end of a tree, its button leading where `link` says. */
const banner = (s: ProjectState, owner: OwnerRef, nodeId: string, link: unknown) =>
  run(
    s,
    { type: 'node.insert', newNodeId: nodeId, owner, parentId: null, componentId: 'cta.banner' },
    { type: 'instance.setProp', owner, nodeId, prop: 'primaryLabel', value: 'Coming soon' },
    { type: 'instance.setProp', owner, nodeId, prop: 'primaryLink', value: link }
  );

describe('links on the published website to drafts', () => {
  it('are problems in Project health, the same links the website export stops on, and never stop a save', () => {
    const start = site();
    const home = start.site.homePageId;
    const s = banner(start, { kind: 'page', id: home }, 'n_soon', { type: 'page', target: 'pg_soon' });
    const found = of(s, 'LINK_TO_DRAFT');
    expect(found).toEqual([expect.objectContaining({ severity: 'error', owner: { kind: 'page', id: home }, nodeId: 'n_soon' })]);
    expect(found[0].message).toBe(
      `${describeDraftLink(s, publicationPlan(s).draftLinks[0])}, a draft the website leaves out. The website export stops until the link is changed or the page is published.`
    );
    expect(draftLinksStop(s)).not.toBeNull();
    // A content error: a save, an edit or an import that brings one in is never refused for it, nor an undo or the AI.
    expect(found.some(blocksSaving)).toBe(false);
    expect(found.every(stopsExportOnly)).toBe(true);
    // On a page, the row leads to the field holding the link (#2150).
    expect(destinationForDiagnostic(s, found[0])).toEqual({
      kind: 'prop',
      owner: { kind: 'page', id: home },
      nodeId: 'n_soon',
      prop: 'primaryLink'
    });
    // Publishing the page clears it, as it clears the export's stop.
    const published = run(s, { type: 'page.update', pageId: 'pg_soon', draft: false });
    expect(of(published, 'LINK_TO_DRAFT')).toEqual([]);
    expect(draftLinksStop(published)).toBeNull();
  });

  it('include a typed address on the public URL, the shared footer, and a published entry’s text, each opening where it is', () => {
    let s = banner(site(), { kind: 'shell', id: 'footer' }, 'n_typed', { type: 'url', target: 'https://example.com/soon/' });
    s = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_winter', body: ['See [the plans](entry:en_secret).'] });
    const found = of(s, 'LINK_TO_DRAFT');
    expect(found.map((d) => [d.owner, d.nodeId])).toEqual(
      expect.arrayContaining([
        [{ kind: 'shell', id: 'footer' }, 'n_typed'],
        [{ kind: 'entry', id: 'en_winter' }, undefined]
      ])
    );
    expect(found).toHaveLength(publicationPlan(s).draftLinks.length);
    const inText = found.find((d) => d.owner?.kind === 'entry')!;
    expect(inText.message).toContain('goes to Secret plans');
    expect(inText.message).toContain('or the entry is published.');
    expect(destinationForDiagnostic(s, inText)).toEqual({ kind: 'entry', collectionId: 'posts', entryId: 'en_winter', field: 'body' });
    // Two links in one node, or in one entry's text, are two problems: each has a place of its own.
    expect(new Set(found.map((d) => d.site)).size).toBe(found.length);
  });

  it('in a collection’s layout open the layout on the entry whose page shows the link', () => {
    const s = banner(site(), { kind: 'template', id: 'posts' }, 'n_layout', { type: 'page', target: 'pg_soon' });
    const found = of(s, 'LINK_TO_DRAFT').filter((d) => d.owner?.kind === 'template');
    expect(found).toHaveLength(1);
    // The finding says which entry's page shows it, outside what tells it apart, and its row opens that entry's page.
    expect(found[0].entryId).toBe('en_winter');
    expect(destinationForDiagnostic(s, found[0])).toEqual({
      kind: 'element',
      owner: { kind: 'template', id: 'posts' },
      nodeId: 'n_layout',
      entryId: 'en_winter'
    });
    expect(destinationForDiagnostic(s, { ...found[0], entryId: 'en_other' })).toMatchObject({ entryId: 'en_other' });
    expect(diagnosticKey({ ...found[0], entryId: 'en_other' })).toBe(diagnosticKey(found[0]));
  });

  it('are left out of the Export dialog’s count of other notes, since the dialog lists them itself', () => {
    const start = site();
    const s = banner(start, { kind: 'page', id: start.site.homePageId }, 'n_soon', { type: 'page', target: 'pg_soon' });
    const diagnostics = validateState(s);
    const other: Diagnostic = { severity: 'warning', code: 'X', message: 'Something else to check.' };
    const notes = healthNotes({ seo: [], diagnostics: [...diagnostics, other], shown: [] });
    const without = diagnostics.filter((d) => d.code !== 'LINK_TO_DRAFT');
    expect(diagnostics.length).toBeGreaterThan(without.length);
    expect(notes).toEqual(healthNotes({ seo: [], diagnostics: [...without, other], shown: [] }));
    // Everything else is still counted: the starter's sample content apart from the notes (#1782).
    const samples = without.filter(isSampleFinding);
    expect(samples.length).toBeGreaterThan(0);
    expect(notes.samples).toBe(samples.length);
    const own = without.filter((d) => !isSampleFinding(d));
    expect(notes.problems).toBe(own.filter((d) => d.severity === 'error').length);
    expect(notes.warnings).toBe(own.filter((d) => d.severity === 'warning').length + 1);
  });
});

describe('images the published website shows as empty placeholder boxes', () => {
  it('are warnings for the starter’s sections with no picture chosen, and none once pictures are', () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    const found = of(empty, 'IMAGE_UNFILLED');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((d) => d.severity === 'warning')).toBe(true);
    expect(found.map((d) => d.message)).toContain(
      `${empty.pages[empty.site.homePageId].title}: Split hero shows an image with no picture chosen, so visitors see an empty placeholder box. Choose a picture for it. It is part of the component’s design, so it can’t be removed on its own.`
    );
    // Each leads to its placement on the page.
    const hero = found.find((d) => d.message.includes('Split hero'))!;
    expect(empty.pages[empty.site.homePageId].nodes[hero.nodeId!]?.kind).toBe('instance');
    expect(of(createStarterState('business', 'Riverside Studio', true), 'IMAGE_UNFILLED')).toEqual([]);
  });

  it('leave out a code section whose markup shows its image only once it has one', () => {
    const s = createStarterState('blank', 'Studio', true);
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const placed = run(
      s,
      { type: 'node.insert', newNodeId: 'n_hero', owner, parentId: null, componentId: 'hero.split' },
      { type: 'node.insert', newNodeId: 'n_feature', owner, parentId: null, componentId: 'block.feature' }
    );
    // A Split hero shows its image whatever it is; a Feature shows its image only while it has one (`{#if has(image)}`).
    expect(of(placed, 'IMAGE_UNFILLED').map((d) => d.nodeId)).toEqual(['n_hero']);
  });

  it('read a code section’s guard by what each of its names holds', () => {
    const s = createStarterState('blank', 'Studio', true);
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const placed = run(s, { type: 'node.insert', newNodeId: 'n_feature', owner, parentId: null, componentId: 'block.feature' });
    const feature = placed.components[(placed.pages[owner.id].nodes.n_feature as InstanceNode).definitionId];
    const withSource = (source: string) => {
      const t = structuredClone(placed);
      t.components[feature.id] = { ...feature, source };
      return of(t, 'IMAGE_UNFILLED').map((d) => d.nodeId);
    };
    const script = `<script>\n  import SoImage from '../runtime/Image.svelte';\n  let { image } = $props();\n</script>\n`;
    // A name that holds whether the image has a picture hides it while it has none.
    expect(withSource(`${script}{@const showPicture = !!image?.src}{#if showPicture}<SoImage {image} />{/if}`)).toEqual([]);
    // One declared again in another block to hold something else does not: the placeholder shows.
    expect(
      withSource(
        `${script}{#if true}{@const showPicture = !!image?.src}{/if}{#if true}{@const showPicture = true}{#if showPicture}<SoImage {image} />{/if}{/if}`
      )
    ).toEqual(['n_feature']);
    // Nor does a declaration held in a comment.
    expect(withSource(`${script}<!-- {@const shown = !!image?.src} -->{#if shown}<SoImage {image} />{/if}`)).toEqual(['n_feature']);
    // With no guard at all, the placeholder shows.
    expect(withSource(`${script}<SoImage {image} />`)).toEqual(['n_feature']);
  });

  it('leave out drafts, images hidden while empty, decorative and filled ones', () => {
    const s = createStarterState('blank', 'Studio', true);
    const hero = projectDesign(s, SPLIT_HERO).id;
    const team = projectDesign(s, TEAM).id;
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    let t = run(
      s,
      { type: 'node.insert', newNodeId: 'n_hero', owner: home, parentId: null, definitionId: hero },
      // People with no portrait show none: the design hides the image while it is empty.
      { type: 'node.insert', newNodeId: 'n_team', owner: home, parentId: null, definitionId: team },
      { type: 'page.create', pageId: 'pg_soon', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon', draft: true },
      { type: 'node.insert', newNodeId: 'n_hidden', owner: { kind: 'page', id: 'pg_soon' }, parentId: null, definitionId: hero }
    );
    expect(of(t, 'IMAGE_UNFILLED').map((d) => [d.owner?.id, d.nodeId])).toEqual([[home.id, 'n_hero']]);
    expect(unfilledImages(t, t.pages.pg_soon)).toHaveLength(1);
    // Publishing the draft brings its image in.
    expect(of(run(t, { type: 'page.update', pageId: 'pg_soon', draft: false }), 'IMAGE_UNFILLED')).toHaveLength(2);
    // Marked decorative (as the issue asks: the runtime still draws its box), or with a picture: no warning.
    const asset = {
      id: 'img_studio',
      name: 'Studio',
      file: 'static/assets/img_studio.png',
      mime: 'image/png',
      bytes: 1000,
      width: 1200,
      height: 800,
      hash: 'img_studio',
      kind: 'image' as const,
      createdAt: '2026-11-24T09:00:00.000Z'
    };
    t = run(t, { type: 'asset.add', asset });
    t = run(t, {
      type: 'instance.setProp',
      owner: home,
      nodeId: 'n_hero',
      prop: 'image',
      value: { assetId: null, alt: '', decorative: true }
    });
    expect(of(t, 'IMAGE_UNFILLED')).toEqual([]);
    t = run(t, { type: 'instance.setProp', owner: home, nodeId: 'n_hero', prop: 'image', value: { assetId: asset.id, alt: 'A studio' } });
    expect(of(t, 'IMAGE_UNFILLED')).toEqual([]);
  });

  it('report each empty item of a list once, and a portrait the design always shows', () => {
    const SHOWN: DesignSpec = {
      ...TEAM,
      componentId: 'project.team-shown',
      name: 'Team shown',
      build: (b) =>
        b.el('root', 'section', { name: 'Section' }, [
          b.text('heading', 'h2', prop('heading'), { name: 'Heading' }),
          b.repeat('members', 'people', [
            b.el('member', 'div', { name: 'Person' }, [b.image('portrait', item('portrait'), { name: 'Portrait' })])
          ])
        ])
    };
    const s = createStarterState('blank', 'Studio', true);
    const shown = projectDesign(s, SHOWN).id;
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(s, { type: 'node.insert', newNodeId: 'n_team', owner: home, parentId: null, definitionId: shown });
    const found = of(t, 'IMAGE_UNFILLED');
    expect(found).toHaveLength(3);
    expect(found[0].message).toBe(
      'Home: Team shown shows “Portrait” for “Hannah Wells” with no picture chosen, so visitors see an empty placeholder box. Choose a picture for it, or remove that person from the list.'
    );
    expect(new Set(found.map((d) => d.site)).size).toBe(3);
    void P;
    const content = { ...t, manifest: { ...t.manifest, editingMode: 'content' as const } };
    expect(of(content, 'IMAGE_UNFILLED')).toHaveLength(3);
    for (const d of of(content, 'IMAGE_UNFILLED')) expect(d.message).not.toContain('from the list');
    // At the fewest the list may hold, no item can go: only a picture fills the box.
    for (const limit of [{ min: 3 }, { required: true }]) {
      const least = structuredClone(t);
      Object.assign(least.components[shown].properties.people, limit);
      const node = least.pages[home.id].nodes.n_team as InstanceNode;
      if ('required' in limit) node.props.people = (node.props.people as unknown[]).slice(0, 1);
      for (const d of of(least, 'IMAGE_UNFILLED'))
        expect(d.message).toMatch(/Choose a picture for it\. It is part of the component’s design/);
      expect(of(least, 'IMAGE_UNFILLED').length).toBeGreaterThan(0);
    }
  });

  it('offer removing an image only where it is an element of its own (#6359)', () => {
    const s = createStarterState('blank', 'Studio', true);
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(
      s,
      { type: 'node.insert', newNodeId: 'n_image', owner, parentId: null, primitive: 'image' },
      { type: 'node.insert', newNodeId: 'n_hero', owner, parentId: null, componentId: 'hero.split' }
    );
    const advice = Object.fromEntries(
      of(t, 'IMAGE_UNFILLED').map((d) => [d.nodeId, d.message.slice(d.message.indexOf('Choose a picture'))])
    );
    expect(advice).toEqual({
      n_image: 'Choose a picture for it, or remove it.',
      n_hero: 'Choose a picture for it. It is part of the component’s design, so it can’t be removed on its own.'
    });
    // Content mode keeps every element, and a lock keeps the picture too until it is taken off.
    const content = { ...t, manifest: { ...t.manifest, editingMode: 'content' as const } };
    expect(of(content, 'IMAGE_UNFILLED').find((d) => d.nodeId === 'n_image')!.message).toMatch(/Choose a picture for it\.$/);
    const locked = run(t, { type: 'node.setLocked', owner, nodeId: 'n_image', locked: true });
    expect(of(locked, 'IMAGE_UNFILLED').find((d) => d.nodeId === 'n_image')!.message).toMatch(
      /It is locked: unlock it, then choose a picture for it\.$/
    );
    // In Content mode nothing is unlocked until design editing is.
    const both = { ...locked, manifest: content.manifest };
    expect(of(both, 'IMAGE_UNFILLED').find((d) => d.nodeId === 'n_image')!.message).toMatch(
      /It is locked: unlock design editing, then unlock it, then choose a picture for it\.$/
    );
    // The advice holds: the image of its own can be deleted.
    expect(of(run(t, { type: 'node.remove', owner, nodeId: 'n_image' }), 'IMAGE_UNFILLED').map((d) => d.nodeId)).toEqual(['n_hero']);
  });
});

describe('where an image with no picture is chosen from (#4112)', () => {
  const unfilled = (s: ProjectState, nodeId: string) => of(s, 'IMAGE_UNFILLED').filter((d) => d.nodeId === nodeId);

  it('is the section’s image field, its picker focused', () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    const home: OwnerRef = { kind: 'page', id: empty.site.homePageId };
    const placed = Object.values(empty.pages[home.id].nodes).find(
      (n) => n.kind === 'instance' && empty.components[n.definitionId]?.componentId === 'hero.split'
    )!;
    const [hero] = unfilled(empty, placed.id);
    expect(destinationForDiagnostic(empty, hero)).toEqual({ kind: 'prop', owner: home, nodeId: placed.id, prop: 'image' });
  });

  it('is a design section’s image field', () => {
    const s = createStarterState('blank', 'Studio', true);
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(s, {
      type: 'node.insert',
      newNodeId: 'n_hero',
      owner: home,
      parentId: null,
      definitionId: projectDesign(s, SPLIT_HERO).id
    });
    const [hero] = unfilled(t, 'n_hero');
    expect(destinationForDiagnostic(t, hero)).toEqual({ kind: 'prop', owner: home, nodeId: 'n_hero', prop: 'image' });
  });

  it('is each gallery item’s own image field', () => {
    const s = createStarterState('blank', 'Studio', true);
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const rows = ['it_dock', 'it_pier'].map((id, i) => ({ id, image: { assetId: null, alt: '' }, caption: `Photo ${i + 1}` }));
    const t = run(
      s,
      { type: 'node.insert', newNodeId: 'n_gallery', owner: home, parentId: null, componentId: 'media.gallery' },
      { type: 'instance.setProp', owner: home, nodeId: 'n_gallery', prop: 'images', value: rows }
    );
    expect(unfilled(t, 'n_gallery').map((d) => destinationForDiagnostic(t, d))).toEqual(
      rows.map((r) => ({ kind: 'prop', owner: home, nodeId: 'n_gallery', prop: 'images', itemId: r.id, field: 'image' }))
    );
  });

  /** A Team whose people each show their portrait, picture or not. */
  const SHOWN: DesignSpec = {
    ...TEAM,
    componentId: 'project.team-shown',
    name: 'Team shown',
    build: (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.repeat('members', 'people', [
          b.el('member', 'div', { name: 'Person' }, [
            b.image('portrait', item('portrait'), { name: 'Portrait' }),
            b.text('name', 'h3', item('name'), { name: 'Name' })
          ])
        ])
      ])
  };

  it('is each item’s field of a design that repeats a list', () => {
    const s = createStarterState('blank', 'Studio', true);
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(s, { type: 'node.insert', newNodeId: 'n_team', owner: home, parentId: null, definitionId: projectDesign(s, SHOWN).id });
    const people = (t.pages[home.id].nodes.n_team as InstanceNode).props.people as Array<{ id: string }>;
    expect(people).toHaveLength(3);
    expect(unfilled(t, 'n_team').map((d) => destinationForDiagnostic(t, d))).toEqual(
      people.map((p) => ({ kind: 'prop', owner: home, nodeId: 'n_team', prop: 'people', itemId: p.id, field: 'portrait' }))
    );
  });

  it('is the section itself for a list a collection fills, whose rows are its entries', () => {
    const s = createStarterState('blank', 'Studio', true);
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(
      s,
      { type: 'collection.create', collectionId: 'staff' },
      { type: 'entry.create', collectionId: 'staff', entryId: 'en_ines', title: 'Ines Moreau', publishedAt: '2026-01-12', draft: false },
      { type: 'node.insert', newNodeId: 'n_team', owner: home, parentId: null, definitionId: projectDesign(s, SHOWN).id },
      {
        type: 'instance.setListSource',
        owner: home,
        nodeId: 'n_team',
        prop: 'people',
        source: { query: { collectionId: 'staff' }, fields: { name: 'title' } }
      }
    );
    // The entry's row shows the portrait's empty default, and the Inspector shows the connection, not that row.
    const found = unfilled(t, 'n_team');
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('for “Ines Moreau”');
    expect(found[0].site!.split(/[|/]/)).toContain('en_ines');
    expect(found[0].at).toBeUndefined();
    expect(destinationForDiagnostic(t, found[0])).toBeNull();
    expect(diagnosticTarget(t, found[0])).toEqual({ owner: home, instancePath: [], nodeId: 'n_team' });
  });

  it('is the element itself for a plain Image element, which has no field to fill', () => {
    const s = createStarterState('blank', 'Studio', true);
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const t = run(s, { type: 'node.insert', newNodeId: 'n_photo', owner: home, parentId: null, primitive: 'image' });
    const [photo] = unfilled(t, 'n_photo');
    expect(photo).toBeDefined();
    expect(photo.at).toBeUndefined();
    expect(destinationForDiagnostic(t, photo)).toBeNull();
    expect(diagnosticTarget(t, photo)).toEqual({ owner: home, instancePath: [], nodeId: 'n_photo' });
  });
});

describe('the starter’s sample contact details in Project health', () => {
  /** A business site whose publisher, in Site settings, is still given the sample details. */
  const withIdentity = () =>
    run(createStarterState('business', 'Riverside Studio', true), {
      type: 'site.update',
      identity: { kind: 'Organization', email: SAMPLE_CONTACT.email, telephone: '+1 (555) 0134', address: SAMPLE_CONTACT.address }
    } as EditOperation);

  it('finds a sample detail in Site settings as well as on the pages', () => {
    const blank = run(createStarterState('blank', 'Studio', true), {
      type: 'site.update',
      identity: { kind: 'Organization', email: SAMPLE_CONTACT.email }
    } as EditOperation);
    const groups = sampleContactMatches(blank);
    expect(groups).toEqual([expect.objectContaining({ kind: 'email', value: SAMPLE_CONTACT.email, matches: [], identity: 'email' })]);
    const all = sampleContactMatches(withIdentity());
    expect(all.map((g) => [g.kind, g.identity])).toEqual([
      ['email', 'email'],
      ['phone', 'telephone'],
      ['address', 'address']
    ]);
    // Another address or number in Site settings is not the sample, even with the sample inside it.
    for (const identity of [
      { email: 'hello@example.com.au' },
      { email: "o'hello@example.com" },
      { telephone: '+27 1 555 0134' },
      { address: '12 Harbor Lane, Millbrook East' }
    ])
      expect(
        sampleContactMatches(
          run(createStarterState('blank', 'Studio', true), {
            type: 'site.update',
            identity: { kind: 'Organization', ...identity }
          } as EditOperation)
        ),
        JSON.stringify(identity)
      ).toEqual([]);
    // The starter's footer holds the samples on its own; with Site settings giving them too, a group has both.
    const footer = sampleContactMatches(createStarterState('business', 'Riverside Studio', true));
    expect(footer.length).toBeGreaterThan(0);
    expect(footer.every((g) => g.matches.length > 0 && g.identity === undefined)).toBe(true);
    expect(all.every((g) => g.matches.length > 0)).toBe(true);
  });

  it('marks the publisher field with no value of its own, until the detail is entered there (#4114)', () => {
    const starter = createStarterState('business', 'Riverside Studio', true);
    const marks = (s: ProjectState) => sampleContactMatches(s).map((g) => [g.kind, g.unset, g.identity]);
    expect(marks(starter)).toEqual([
      ['email', 'email', undefined],
      ['phone', 'telephone', undefined],
      ['address', 'address', undefined]
    ]);
    // Entered in Site details, the sections showing the sample follow it and the row goes.
    const entered = run(starter, { type: 'site.update', identity: { email: 'studio@riverside.example' } } as EditOperation);
    expect(sampleContactMatches(entered).map((g) => g.kind)).toEqual(['phone', 'address']);
    // Held by the publisher, as the sample or as another value, its field is not empty.
    expect(marks(withIdentity()).map(([, unset]) => unset)).toEqual([undefined, undefined, undefined]);
    // Each of its own, set without the sections following: the sample stays on the pages, with nothing to mark.
    const own = structuredClone(starter);
    own.site.identity = { email: 'studio@riverside.example', telephone: '+27 21 555 0199', address: '4 Kloof Street' };
    expect(marks(own)).toEqual([
      ['email', undefined, undefined],
      ['phone', undefined, undefined],
      ['address', undefined, undefined]
    ]);
    // A value edited in by hand that the website leaves out is none.
    const unusable = structuredClone(starter);
    unusable.site.identity = { email: 'not an address', telephone: '   ', address: 12 as unknown as string };
    expect(marks(unusable).map(([, unset]) => unset)).toEqual(['email', 'telephone', 'address']);
  });

  it('is one warning for each detail not kept, and keeping one takes its warning away', () => {
    const s = withIdentity();
    const groups = sampleContactMatches(s);
    const warned = sampleDiagnostics(groups, []);
    expect(warned.map((d) => [d.severity, d.code, sampleKeyOf(d)])).toEqual([
      ['warning', 'SAMPLE_CONTACT', 'email'],
      ['warning', 'SAMPLE_CONTACT', 'phone'],
      ['warning', 'SAMPLE_CONTACT', 'address']
    ]);
    expect(warned[0].message).toMatch(
      /^Sample email address: hello@example\.com came with the starter and is still on the website \(.+, and in Site settings, under Published by\)/
    );
    expect(sampleDiagnostics(groups, [SAMPLE_CONTACT.email]).map(sampleKeyOf)).toEqual(['phone', 'address']);
    expect(sampleDiagnostics(groups, [SAMPLE_CONTACT.phone, SAMPLE_CONTACT.address]).map(sampleKeyOf)).toEqual(['email']);
  });

  it('leaves a project the scan cannot read with none listed, rather than taking the editor down', () => {
    const s = structuredClone(withIdentity());
    const page = s.pages[s.site.homePageId];
    // An element with a newer version's keyed children, as a read-only project can hold it.
    (page.nodes as Record<string, unknown>).n_bad = { id: 'n_bad', kind: 'element', tag: 'div', children: { main: 'n_x' } };
    page.rootIds.push('n_bad');
    expect(() => sampleContactMatches(s)).toThrow();
    expect(sampleGroups(s)).toEqual([]);
    expect(healthDiagnostics(s, [], [])).toEqual([]);
  });

  it('is counted with the project’s own findings, the same list while nothing changes', () => {
    const s = withIdentity();
    const own: Diagnostic[] = [{ severity: 'error', code: 'X', message: 'x' }];
    const kept: string[] = [];
    const all = healthDiagnostics(s, own, kept);
    expect(all.slice(0, 1)).toEqual(own);
    expect(all.filter((d) => d.code === 'SAMPLE_CONTACT')).toHaveLength(3);
    expect(healthDiagnostics(s, own, kept)).toBe(all);
    // New findings from the project are listed in their place, with the same samples.
    const next: Diagnostic[] = [{ severity: 'warning', code: 'Y', message: 'y' }];
    expect(healthDiagnostics(s, next, kept).map((d) => d.code)).toEqual(['Y', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT']);
    // A project without samples lists its own findings alone.
    const blank = createStarterState('blank', 'Studio', true);
    expect(healthDiagnostics(blank, own, kept)).toBe(own);
    // A detail kept on purpose leaves the list; all three kept, the project's own findings are all there is.
    expect(healthDiagnostics(s, own, [SAMPLE_CONTACT.email]).filter((d) => d.code === 'SAMPLE_CONTACT')).toHaveLength(2);
    expect(healthDiagnostics(s, own, groupsValues(s))).toBe(own);
  });
});

const groupsValues = (s: ProjectState) => sampleContactMatches(s).map((g) => g.value);
