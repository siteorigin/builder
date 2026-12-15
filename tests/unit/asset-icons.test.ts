/**
 * Icons drawn from a single-colour SVG in the project's Assets (#2112): an icon value `asset:<assetId>` names one. Every
 * place that takes an icon accepts it while the asset is an SVG the library imported; its uses are counted, so it can't
 * be removed, relinked to a picture that is no SVG, or replaced by one where it is an icon; a paste and a package carry
 * it; and the generated site draws it as a mask in the current colour from its address in the site.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { removeRendered, serverHtml } from './generated-site';
import { compile } from 'svelte/compiler';
import type { AssetRecord, IconNode, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages, captureClipboard } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { iconSvelte, iconsJs, usedAssetIcons } from '@generator/runtime-files';
import { assetIconProblem, isSvgIconAsset, parseAssetIcon, resolveAssetIcon } from '@shared/asset-icons';
import { imageUseRows } from '../../src/renderer/src/lib/asset-uses';
import { searchSvgIcons, svgIconOptions } from '../../src/renderer/src/lib/icon-search';
import { assetSummary } from '@agent/tools';
import { libraryAsShipped } from '../../src/main/publication';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

afterAll(() => removeRendered());

const at = '2026-01-01T00:00:00.000Z';
const svg = (id: string, name: string, file = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-1a2b3c4d`): AssetRecord => ({
  id,
  name,
  file: `static/assets/${file}.svg`,
  mime: 'image/svg+xml',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: at
});
const png = (id: string, name: string): AssetRecord => ({
  id,
  name,
  file: `static/assets/${name.toLowerCase()}-1a2b3c4d.png`,
  mime: 'image/png',
  bytes: 10,
  width: 8,
  height: 8,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: at
});

const MARK = 'asset:a_mark';
const SECTION = 'n_section01';

/** A blank site with a client's mark and another SVG in Assets, a photo, and one Section on Home. */
function site(): { s: ProjectState; home: OwnerRef } {
  const s = createStarterState('blank', 'Studio', false);
  const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const r = applyOperations(s, [
    { type: 'asset.add', asset: svg('a_mark', 'Client mark') },
    { type: 'asset.add', asset: svg('a_other', 'Other mark') },
    { type: 'asset.add', asset: png('a_photo', 'Photo') },
    { type: 'node.insert', newNodeId: SECTION, owner: home, parentId: null, componentId: 'layout.section' }
  ]);
  return { s: r.state, home };
}

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops);
const insert = (s: ProjectState, home: OwnerRef, op: Partial<Extract<EditOperation, { type: 'node.insert' }>>) => {
  const r = apply(s, [{ type: 'node.insert', owner: home, parentId: SECTION, slot: 'content', ...op } as EditOperation]);
  return { s: r.state, id: r.results[0].nodeId as string };
};
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

/** Home with an icon showing the mark, and a feature grid one of whose items shows it too. */
function marked() {
  const { s: start, home } = site();
  let { s, id: iconId } = insert(start, home, { primitive: 'icon' });
  s = apply(s, [{ type: 'node.setContent', owner: home, nodeId: iconId, field: 'icon', value: MARK }]).state;
  const grid = insert(s, home, {
    componentId: 'features.grid',
    props: {
      items: [
        { id: 'f1', title: 'Ours', icon: MARK },
        { id: 'f2', title: 'Theirs', icon: 'star' }
      ]
    }
  });
  return { s: grid.s, home, iconId, gridId: grid.id };
}

describe('the asset: icon value', () => {
  it('names an asset ID, and only an imported SVG can be one', () => {
    expect(parseAssetIcon(MARK)).toBe('a_mark');
    expect(parseAssetIcon('asset:')).toBeUndefined();
    expect(parseAssetIcon('asset:../x')).toBeUndefined();
    expect(parseAssetIcon('sparkles')).toBeUndefined();
    // An ID as long as the library makes them is still one: longer than the old 40-character icon names.
    expect(parseAssetIcon(`asset:a${'b'.repeat(60)}`)).toBe(`a${'b'.repeat(60)}`);
    expect(isSvgIconAsset(svg('a', 'Mark'))).toBe(true);
    expect(isSvgIconAsset(png('a', 'Photo'))).toBe(false);
    expect(isSvgIconAsset({ ...svg('a', 'Mark'), file: 'static/assets/sub/mark.svg' })).toBe(false);
    expect(isSvgIconAsset({ ...svg('a', 'Mark'), file: 'static/assets/mark.svg.png' })).toBe(false);
    expect(isSvgIconAsset({ ...svg('a', 'Mark'), kind: 'document' })).toBe(false);
    expect(isSvgIconAsset({ ...svg('a', 'Mark'), mime: 'image/png' })).toBe(false);
    const assets = { a_mark: svg('a_mark', 'Client mark'), a_photo: png('a_photo', 'Photo') };
    expect(resolveAssetIcon(assets, MARK)?.id).toBe('a_mark');
    expect(resolveAssetIcon(assets, 'asset:a_photo')).toBeUndefined();
    expect(assetIconProblem(assets, 'asset:a_photo')).toMatch(/"Photo" is not an SVG/);
    expect(assetIconProblem(assets, 'asset:a_gone')).toMatch(/no asset "a_gone"/);
    expect(assetIconProblem(assets, 'star')).toBeUndefined();
  });
});

describe('icon fields taking an SVG from Assets', () => {
  it('takes one for an icon, a button, a badge, an icon divider and a component’s list item, and the project stays valid', () => {
    const { s: start, home } = site();
    const icon = insert(start, home, { primitive: 'icon' });
    let s = apply(icon.s, [{ type: 'node.setContent', owner: home, nodeId: icon.id, field: 'icon', value: MARK }]).state;
    expect((s.pages[home.id].nodes[icon.id] as IconNode).icon).toBe(MARK);
    const button = insert(s, home, { primitive: 'button', text: 'Call' });
    s = apply(button.s, [{ type: 'node.setContent', owner: home, nodeId: button.id, field: 'icon', value: MARK }]).state;
    expect((s.pages[home.id].nodes[button.id] as { icon?: string }).icon).toBe(MARK);
    const badge = insert(s, home, { primitive: 'badge', text: 'Partner', icon: MARK });
    s = badge.s;
    expect(Object.values(s.pages[home.id].nodes).filter((n) => n.kind === 'icon' && n.icon === MARK)).toHaveLength(2);
    const divider = insert(s, home, { primitive: 'divider', shape: 'icon', icon: 'asset:a_other' });
    s = divider.s;
    expect((s.pages[home.id].nodes[divider.id] as { icon?: string }).icon).toBe('asset:a_other');
    const grid = insert(s, home, { componentId: 'features.grid', props: { items: [{ id: 'f1', title: 'Ours', icon: MARK }] } });
    expect(((grid.s.pages[home.id].nodes[grid.id] as InstanceNode).props.items as Array<{ icon: string }>)[0].icon).toBe(MARK);
    expect(errors(grid.s)).toEqual([]);
  });

  it('refuses a picture that is no SVG, an asset that is gone and a name that is no icon', () => {
    const { s: start, home } = site();
    const { s, id } = insert(start, home, { primitive: 'icon' });
    const set = (value: string) => () => apply(s, [{ type: 'node.setContent', owner: home, nodeId: id, field: 'icon', value }]);
    expect(set('asset:a_photo')).toThrow(/"Photo" is not an SVG/);
    expect(set('asset:a_gone')).toThrow(/no asset "a_gone"/);
    expect(set('not-an-icon')).toThrow(/is not an available icon/);
    expect(() => insert(s, home, { primitive: 'badge', text: 'x', icon: 'asset:a_photo' })).toThrow(/not an SVG/);
    const button = insert(s, home, { primitive: 'button', text: 'Call' });
    expect(() =>
      apply(button.s, [{ type: 'node.setContent', owner: home, nodeId: button.id, field: 'icon', value: 'asset:a_photo' }])
    ).toThrow(/not an SVG/);
    const divider = insert(s, home, { primitive: 'divider', shape: 'icon' });
    expect(() =>
      apply(divider.s, [{ type: 'node.setContent', owner: home, nodeId: divider.id, field: 'icon', value: 'asset:a_gone' }])
    ).toThrow(/no asset "a_gone"/);
    expect(() =>
      insert(s, home, { componentId: 'features.grid', props: { items: [{ id: 'f1', title: 'x', icon: 'asset:a_photo' }] } })
    ).toThrow(/not an SVG/);
  });

  it('reports an icon divider whose SVG is not one any more, as it does an unknown name', () => {
    const { s: start, home } = site();
    const { s, id } = insert(start, home, { primitive: 'divider', shape: 'icon', icon: MARK });
    const broken = structuredClone(s);
    (broken.pages[home.id].nodes[id] as { icon: string }).icon = 'asset:a_photo';
    expect(errors(s)).toEqual([]);
    expect(errors(broken).map((d) => d.code)).toContain('DIVIDER_INVALID');
    (broken.pages[home.id].nodes[id] as { icon: string }).icon = 'asset:a_gone';
    expect(errors(broken).map((d) => d.code)).toContain('DIVIDER_INVALID');
  });
});

describe('the uses of an SVG shown as an icon', () => {
  it('counts each icon, lists it in Where used, and keeps text that reads alike out of both', () => {
    const { s: start, home, iconId, gridId } = marked();
    // A heading, or a list item's title, whose words happen to be the value is no icon.
    let s = insert(start, home, { primitive: 'heading', text: MARK }).s;
    const grid = s.pages[home.id].nodes[gridId] as InstanceNode;
    s = apply(s, [
      {
        type: 'instance.setProp',
        owner: home,
        nodeId: gridId,
        prop: 'items',
        value: [...(grid.props.items as object[]), { id: 'f3', title: MARK, icon: 'leaf' }]
      }
    ]).state;
    expect(assetUsages(s).a_mark).toBe(2);
    const rows = imageUseRows(s, 'a_mark');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.asIcon)).toBe(true);
    expect(rows.map((r) => r.at?.nodeId)).toEqual([iconId, gridId]);
    expect(rows[1].field).toEqual({ prop: 'items', itemId: 'f1', field: 'icon' });
  });

  it('counts an SVG a component’s property starts with', () => {
    const { s: start, home } = site();
    const { s, id } = insert(start, home, { primitive: 'icon' });
    const made = apply(s, [{ type: 'node.setContent', owner: home, nodeId: id, field: 'icon', value: MARK }]).state;
    const def = apply(made, [{ type: 'component.createFromNode', owner: home, nodeId: id, name: 'Mark' }]);
    // The design's icon became a property whose default is the mark, which the placement shows and follows (#2831).
    expect(assetUsages(def.state).a_mark).toBe(1);
    expect(Object.hasOwn((def.state.pages[home.id].nodes[def.results[0].nodeId as string] as InstanceNode).props, 'icon')).toBe(false);
    expect(imageUseRows(def.state, 'a_mark').some((r) => r.definitionId === def.results[0].definitionId)).toBe(true);
  });

  it('counts an SVG a text or choice property starts with when the design shows that property as an icon', () => {
    const { s: start, home } = site();
    const { s, id } = insert(start, home, { primitive: 'icon' });
    const made = apply(s, [{ type: 'component.createFromNode', owner: home, nodeId: id, name: 'Mark' }]);
    const defId = made.results[0].definitionId as string;
    const bound = structuredClone(made.state);
    const def = bound.components[defId];
    def.properties.label = { type: 'string', label: 'Label', default: MARK };
    def.properties.caption = { type: 'string', label: 'Caption', default: 'asset:a_other' };
    (Object.values(def.tree!.nodes).find((n) => n.kind === 'icon') as IconNode).icon = { $prop: 'label' } as unknown as string;
    // The label feeds the icon; the caption, shown nowhere as one, is text.
    expect(assetUsages(bound).a_mark).toBe(1);
    expect(assetUsages(bound).a_other ?? 0).toBe(0);
    expect(imageUseRows(bound, 'a_mark').map((r) => r.prop)).toEqual(['label']);
    expect(() => apply(bound, [{ type: 'asset.remove', assetId: 'a_mark' }])).toThrow(/used 1 time/);
    // A field schema a hand edit left empty is no icon, and counting never trips on it.
    const damaged = structuredClone(bound);
    damaged.components[defId].properties.items = {
      type: 'list',
      label: 'Items',
      itemLabel: 'Item',
      fields: { icon: null },
      default: [{ id: 'i1', icon: MARK }]
    } as never;
    Object.assign(damaged.components[defId].tree!.nodes, {
      n_rep: { id: 'n_rep', kind: 'repeat', list: 'items', children: ['n_ic2'] },
      n_ic2: { id: 'n_ic2', kind: 'icon', icon: { $item: 'icon' } }
    });
    expect(() => assetUsages(damaged)).not.toThrow();
  });

  it('is not removed, nor relinked to a picture that is no SVG, while it is an icon', () => {
    const { s } = marked();
    expect(() => apply(s, [{ type: 'asset.remove', assetId: 'a_mark' }])).toThrow(/used 2 times/);
    const relink = (file: string, mime: string) =>
      apply(s, [{ type: 'asset.relink', assetId: 'a_mark', file, mime, bytes: 12, hash: 'new' }]);
    expect(() => relink('static/assets/mark-2b3c4d5e.png', 'image/png')).toThrow(/used as an icon 2 times, and only an SVG can be an icon/);
    // Another SVG keeps every icon, under the same value.
    const after = relink('static/assets/mark-2b3c4d5e.svg', 'image/svg+xml').state;
    expect(after.assets.assets.a_mark.file).toBe('static/assets/mark-2b3c4d5e.svg');
    expect(assetUsages(after).a_mark).toBe(2);
  });

  it('is replaced by another SVG in every icon, and never by a picture that is no SVG', () => {
    const { s, home, iconId, gridId } = marked();
    // The mark is a photo somewhere too: replacing it everywhere with a PNG would leave its icons blank.
    const { s: both, id: imageId } = insert(s, home, { primitive: 'image' });
    const shown = apply(both, [
      { type: 'node.setContent', owner: home, nodeId: imageId, field: 'image', value: { assetId: 'a_mark', alt: 'Mark' } }
    ]).state;
    expect(() => apply(shown, [{ type: 'asset.replace', assetId: 'a_mark', withAssetId: 'a_photo' }])).toThrow(
      /used as an icon 2 times, and "Photo" is not an SVG/
    );
    // Only the photo's place takes the PNG.
    const photoRow = imageUseRows(shown, 'a_mark').find((r) => !r.asIcon)!;
    const one = apply(shown, [{ type: 'asset.replace', assetId: 'a_mark', withAssetId: 'a_photo', uses: [photoRow.target!] }]).state;
    expect(assetUsages(one).a_mark).toBe(2);
    expect(assetUsages(one).a_photo).toBe(1);
    // Another SVG takes every icon's place, with no description to review.
    const r = apply(shown, [{ type: 'asset.replace', assetId: 'a_mark', withAssetId: 'a_other' }]);
    expect((r.state.pages[home.id].nodes[iconId] as IconNode).icon).toBe('asset:a_other');
    expect(((r.state.pages[home.id].nodes[gridId] as InstanceNode).props.items as Array<{ icon: string }>).map((i) => i.icon)).toEqual([
      'asset:a_other',
      'star'
    ]);
    expect(((r.state.pages[home.id].nodes[gridId] as InstanceNode).props.items as Array<{ title: string }>).map((i) => i.title)).toEqual([
      'Ours',
      'Theirs'
    ]);
    expect(assetUsages(r.state).a_mark ?? 0).toBe(0);
    expect((r.results[0].altReview as unknown[]).length).toBe(1);
  });
});

describe('copying, converting and packaging an SVG icon', () => {
  it('pastes it while it is still an SVG, and says so when it is not', () => {
    const { s, home, iconId } = marked();
    const clip = captureClipboard(s, home.id, iconId);
    expect(clip.icons).toEqual({ a_mark: 'Client mark' });
    const paste = (state: ProjectState) =>
      applyOperations(state, [{ type: 'node.paste', clipboardId: clip.id, toOwner: home, parentId: SECTION, slot: 'content' }], {
        clipboards: [clip]
      });
    const pasted = paste(s);
    expect((pasted.state.pages[home.id].nodes[pasted.results[0].nodeId as string] as IconNode).icon).toBe(MARK);
    // Once no icon shows it, it may become a PNG; the copy can no longer be pasted.
    const freed = apply(s, [
      { type: 'node.remove', owner: home, nodeId: iconId },
      { type: 'asset.replace', assetId: 'a_mark', withAssetId: 'a_other' },
      { type: 'asset.relink', assetId: 'a_mark', file: 'static/assets/mark-2b3c4d5e.png', mime: 'image/png', bytes: 12, hash: 'new' }
    ]).state;
    expect(() => paste(freed)).toThrow(/shows the SVG "Client mark" as an icon/);
  });

  it('refuses to turn a design showing one into code, which would hold it as text the library no longer tracks', () => {
    const { s: start, home } = site();
    const { s, id } = insert(start, home, { primitive: 'icon' });
    const set = apply(s, [{ type: 'node.setContent', owner: home, nodeId: id, field: 'icon', value: MARK }]).state;
    const made = apply(set, [{ type: 'component.createFromNode', owner: home, nodeId: SECTION, name: 'Band' }]);
    const defId = made.results[0].definitionId as string;
    const placement = Object.values(made.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!;
    // Made from a page, the icon is a property the library counts, which a code copy keeps as one.
    expect(() => apply(made.state, [{ type: 'component.convertToCode', owner: home, nodeId: placement.id }])).not.toThrow();
    // Fixed in the design itself, it would be text in the code.
    const fixed = structuredClone(made.state);
    const iconNode = Object.values(fixed.components[defId].tree!.nodes).find((n) => n.kind === 'icon') as IconNode;
    iconNode.icon = MARK;
    expect(() => apply(fixed, [{ type: 'component.convertToCode', owner: home, nodeId: placement.id }])).toThrow(
      /"Client mark" from Assets as an icon in its design/
    );
  });
});

describe('the generated site', () => {
  it('lists each SVG shown as an icon by its address in the site, and draws it as a mask in the current colour', async () => {
    const { s } = marked();
    const files = generateProject(s, { instrument: false });
    const icons = files.get(`${RUNTIME_DIR}/icons.js`)!;
    expect(icons).toContain("import { asset } from '$app/paths';");
    expect(icons).toContain('get "asset:a_mark"() {\n\t\treturn asset("assets/client-mark-1a2b3c4d.svg");');
    // Only what an icon shows: the other SVG, used nowhere, stays out.
    expect(icons).not.toContain('a_other');
    const module = await import(
      `data:text/javascript,${encodeURIComponent(icons.replace("import { asset } from '$app/paths';", 'const asset = (p) => "/base/" + p;'))}`
    );
    expect(module.ASSET_ICONS['asset:a_mark']).toBe('/base/assets/client-mark-1a2b3c4d.svg');
    const svelte = iconSvelte();
    expect(svelte).toContain("class={['so-icon', 'so-icon--mask', className]}");
    expect(svelte).toMatch(/\.so-icon__mask \{[^}]*background-color: currentColor;[^}]*mask-size: contain;/);
    expect(() => compile(svelte, { generate: 'server' })).not.toThrow();
  });

  it('renders the page with the SVG as a mask from its address, and a bundled icon as ever', async () => {
    const { s } = marked();
    const html = (await serverHtml(generateProject(s, { instrument: false }), 'asset-icons-', 'src/routes/+page.svelte', true)).replace(
      /<!--[\s\S]*?-->/g,
      ''
    );
    const masks = [
      ...html.matchAll(/<span[^>]*class="[^"]*so-icon--mask[^"]*"[^>]*><span[^>]*class="so-icon__mask[^"]*"[^>]*><\/span><\/span>/g)
    ].map((m) => m[0]);
    // The icon and the feature grid's first item: both the mark, at its address under the site's base.
    expect(masks).toHaveLength(2);
    for (const m of masks) {
      expect(m).toContain('mask-image: url(&quot;/assets/client-mark-1a2b3c4d.svg&quot;)');
      expect(m).toContain('aria-hidden="true"');
    }
    // The second item's bundled star is still drawn inline.
    expect(html).toMatch(/<svg[^>]*class="[^"]*so-icon[^>]*>\s*<path[^>]*d="M11\.525 2\.295/);
    expect(html).toMatch(
      /\.so-icon__mask[^{]*\{[^}]*background-color:\s*currentColor;[^}]*mask-size:\s*contain[^}]*mask-repeat:\s*no-repeat/
    );
  });

  it('lists none for a value that is no SVG, and still exports ASSET_ICONS', () => {
    const { s, home, iconId } = marked();
    const broken = structuredClone(s);
    (broken.pages[home.id].nodes[iconId] as IconNode).icon = 'asset:a_photo';
    const icons = iconsJs(broken);
    expect(icons).not.toContain('photo-1a2b3c4d');
    // The grid's item still shows the mark.
    expect(icons).toContain('asset("assets/client-mark-1a2b3c4d.svg")');
    expect(iconsJs(site().s)).toContain('export const ASSET_ICONS = {};');
  });

  it('leaves out an SVG only a draft page shows, from the website as published', () => {
    const { s: start } = site();
    const r = apply(start, [
      { type: 'page.create', pageId: 'pg_soon0001', title: 'Coming soon' },
      { type: 'page.update', pageId: 'pg_soon0001', draft: true }
    ]);
    const draft: OwnerRef = { kind: 'page', id: 'pg_soon0001' };
    const sec = apply(r.state, [
      { type: 'node.insert', owner: draft, parentId: null, componentId: 'layout.section', newNodeId: 'n_soonsec1' }
    ]).state;
    const icon = apply(sec, [{ type: 'node.insert', owner: draft, parentId: 'n_soonsec1', slot: 'content', primitive: 'icon' }]);
    const s = apply(icon.state, [
      { type: 'node.setContent', owner: draft, nodeId: icon.results[0].nodeId as string, field: 'icon', value: MARK }
    ]).state;
    expect(usedAssetIcons(s)).toEqual([MARK]);
    expect(usedAssetIcons(publishedState(s))).toEqual([]);
    expect(iconsJs(publishedState(s))).not.toContain('client-mark');
  });
});

describe('publishing an SVG icon', () => {
  it('keeps the record of an SVG only an icon names in the publication’s library', async () => {
    const { s } = marked();
    const dir = mkdtempSync(join(tmpdir(), 'so-icon-pub-'));
    try {
      const shipped = await libraryAsShipped(dir, s);
      expect(Object.keys(shipped.assets.assets)).toContain('a_mark');
      expect(Object.keys(shipped.assets.assets)).not.toContain('a_other');
      // Named in a code component's source, in single quotes, it is kept too; a longer ID that starts alike is not it.
      const coded = apply(site().s, [
        {
          type: 'component.createCode',
          name: 'Mark',
          source:
            "<script>\n  import SoIcon from '$lib/siteorigin/runtime/Icon.svelte';\n</script>\n\n<SoIcon name={'asset:a_other'} />\n<SoIcon name={'asset:a_markX'} />\n"
        } as EditOperation
      ]).state;
      const kept = Object.keys((await libraryAsShipped(dir, coded)).assets.assets);
      expect(kept).toContain('a_other');
      expect(kept).not.toContain('a_mark');
      // Code inside a document's JSON, its quotes escaped, names one too.
      expect(
        Object.keys(
          (await libraryAsShipped(dir, { ...site().s, site: { ...site().s.site, name: '<SoIcon name="asset:a_other" />' } })).assets.assets
        )
      ).toContain('a_other');
      // Words that mention one name nothing.
      const { s: start, home } = site();
      const prose = insert(start, home, { primitive: 'heading', text: 'Our mark is asset:a_mark here' }).s;
      expect(Object.keys((await libraryAsShipped(dir, prose)).assets.assets)).not.toContain('a_mark');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('offering SVGs as icons', () => {
  it('lists the project’s SVGs by name in the picker, leaving out any whose file is gone', () => {
    const { s } = site();
    const options = svgIconOptions(s.assets.assets);
    expect(options).toEqual([
      { value: 'asset:a_mark', name: 'Client mark' },
      { value: 'asset:a_other', name: 'Other mark' }
    ]);
    expect(searchSvgIcons(options, 'client')).toEqual([options[0]]);
    expect(searchSvgIcons(options, 'mark other')).toEqual([options[1]]);
    expect(svgIconOptions(s.assets.assets, [{ assetId: 'a_mark', original: true, damaged: [] }]).map((o) => o.value)).toEqual([
      'asset:a_other'
    ]);
    // Nor one damaged or changed since it was added (#6386): it would draw nothing, or something else.
    for (const originalProblem of ['damaged', 'changed'] as const)
      expect(
        svgIconOptions(s.assets.assets, [{ assetId: 'a_mark', original: false, damaged: [], originalProblem }]).map((o) => o.value)
      ).toEqual(['asset:a_other']);
    // Two of one name are told apart by their files.
    const twins = { ...s.assets.assets, a_twin: svg('a_twin', 'Client mark', 'client-mark-9f8e7d6c') };
    expect(svgIconOptions(twins).map((o) => o.name)).toEqual([
      'Client mark (client-mark-1a2b3c4d.svg)',
      'Client mark (client-mark-9f8e7d6c.svg)',
      'Other mark'
    ]);
  });

  it('gives the assistant the value to set for an SVG, and none for a photo', () => {
    const { s } = site();
    expect(assetSummary(s.assets.assets.a_mark)).toMatchObject({ kind: 'image', assetId: 'a_mark', iconValue: MARK });
    expect(assetSummary(s.assets.assets.a_photo)).not.toHaveProperty('iconValue');
  });
});
