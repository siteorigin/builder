/**
 * Content mode (#2614): the copy edits the Inspector allows are allowed however they arrive. Assets › Replace changes
 * a picture used in one place a client may change; Find and Replace changes a card's words as one patch of its row.
 * What Content mode protects stays refused: a picture used more than once, or one a design shows by default.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, GraphNode, ImageNode, ImageValue, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contentModeRefusal } from '@pipeline/content-mode';
import { imageUses } from '@engine/image-uses';
import { parseRichText } from '@shared/richtext';
import { ProjectSession } from '../../src/main/project/session';
import { findContent, planReplace } from '@shared/find-content';
import { blockState } from '../../src/renderer/src/lib/richtext-commands';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const inContentMode = (s: ProjectState): ProjectState => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });

const image = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A blank site with three library images, a picture element on Home showing `a_once`, and `a_twice` shown twice. */
function pictures() {
  const state = createStarterState('blank', 'Handoff', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  let r = applyOperations(state, [
    { type: 'asset.add', asset: image('a_once') },
    { type: 'asset.add', asset: image('a_twice') },
    { type: 'asset.add', asset: image('a_new') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  const section = r.results.at(-1)!.nodeId as string;
  r = applyOperations(r.state, [
    { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' },
    { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' },
    { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }
  ]);
  const [once, twiceA, twiceB] = r.results.map((x) => x.nodeId as string);
  r = applyOperations(r.state, [
    { type: 'node.setContent', owner, nodeId: once, field: 'image', value: { assetId: 'a_once', alt: 'The studio' } },
    { type: 'node.setContent', owner, nodeId: twiceA, field: 'image', value: { assetId: 'a_twice', alt: 'The team' } },
    { type: 'node.setContent', owner, nodeId: twiceB, field: 'image', value: { assetId: 'a_twice', alt: 'The team' } }
  ]);
  return { state: r.state, owner, once };
}

/** Whether a node is a picture element showing `assetId`. */
const showing = (n: GraphNode, assetId: string): n is ImageNode =>
  n.kind === 'image' && (n.image as ImageValue | undefined)?.assetId === assetId;

const replace = (assetId: string, extra: Partial<Extract<EditOperation, { type: 'asset.replace' }>> = {}): EditOperation => ({
  type: 'asset.replace',
  assetId,
  withAssetId: 'a_new',
  ...extra
});

async function open(start: ProjectState) {
  const dir = mkdtempSync(join(tmpdir(), 'so-content-copy-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, start);
  await s.setEditingMode('content');
  return s;
}

describe('Assets › Replace in Content mode', () => {
  it('replaces a picture used once on a page, as its Inspector field does', async () => {
    const { state, owner, once } = pictures();
    const content = inContentMode(state);
    // The Inspector's own change of the same picture is allowed, and so is the replacement, everywhere or by its use.
    expect(
      contentModeRefusal(content, [
        { type: 'node.setContent', owner, nodeId: once, field: 'image', value: { assetId: 'a_new', alt: 'The studio' } }
      ])
    ).toBeNull();
    expect(contentModeRefusal(content, [replace('a_once')])).toBeNull();
    expect(contentModeRefusal(content, [replace('a_once', { uses: [{ kind: 'node', owner, nodeId: once, path: ['image'] }] })])).toBeNull();
    const s = await open(state);
    expect(await s.apply({ operations: [replace('a_once')] }, { label: 'Replace' })).toMatchObject({ ok: true });
    expect((s.state.pages[owner.id].nodes[once] as ImageNode).image).toMatchObject({ assetId: 'a_new', alt: 'The studio' });
    await s.close();
  });

  it('refuses a picture used more than once, even one of its places chosen, leaving the project as it was', async () => {
    const { state, owner } = pictures();
    const content = inContentMode(state);
    const twice = Object.values(state.pages[owner.id].nodes).find((n) => showing(n, 'a_twice'))!;
    expect(contentModeRefusal(content, [replace('a_twice')])?.message).toMatch(/more than one place.*unlock design editing/i);
    expect(
      contentModeRefusal(content, [replace('a_twice', { uses: [{ kind: 'node', owner, nodeId: twice.id, path: ['image'] }] })])?.message
    ).toMatch(/more than one place/);
    const s = await open(state);
    const revision = s.revision;
    expect(await s.apply({ operations: [replace('a_twice')] }, { label: 'Replace' })).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    expect(s.revision).toBe(revision);
    expect(Object.values(s.state.pages[owner.id].nodes).filter((n) => showing(n, 'a_twice'))).toHaveLength(2);
    await s.close();
  });

  it('counts a use made earlier in the same batch', () => {
    const { state, owner } = pictures();
    const content = inContentMode(state);
    const other = Object.values(state.pages[owner.id].nodes).find((n) => showing(n, 'a_twice'))!;
    const shown: EditOperation = {
      type: 'node.setContent',
      owner,
      nodeId: other.id,
      field: 'image',
      value: { assetId: 'a_once', alt: 'Again' }
    };
    expect(contentModeRefusal(content, [shown])).toBeNull();
    expect(contentModeRefusal(content, [shown, replace('a_once')])).toMatchObject({ operationIndex: 1 });
    expect(contentModeRefusal(content, [replace('a_once'), shown])).toBeNull();
    // A design change before it is still the one named.
    expect(contentModeRefusal(content, [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }, replace('a_once')])).toMatchObject(
      { operationIndex: 0 }
    );
  });

  it('replaces a picture used once in a placement’s list, as its Inspector field does', async () => {
    const { state, owner } = pictures();
    const r = applyOperations(state, [
      { type: 'asset.add', asset: image('a_photo') },
      {
        type: 'node.insert',
        owner,
        parentId: null,
        index: 1,
        componentId: 'media.gallery',
        props: { images: [{ id: 'g0', image: { assetId: 'a_photo', alt: 'The porch' }, caption: 'Porch' }] }
      }
    ]);
    const gallery = r.results.at(-1)!.nodeId as string;
    expect(imageUses(r.state, 'a_photo')).toHaveLength(1);
    expect(contentModeRefusal(inContentMode(r.state), [replace('a_photo')])).toBeNull();
    const s = await open(r.state);
    expect(await s.apply({ operations: [replace('a_photo')] }, { label: 'Replace' })).toMatchObject({ ok: true });
    expect(
      ((s.state.pages[owner.id].nodes[gallery] as InstanceNode).props.images as Array<{ image: { assetId: string } }>)[0].image.assetId
    ).toBe('a_new');
    await s.close();
  });

  it('refuses a picture a design shows by default, and a video', () => {
    const { state, owner, once } = pictures();
    // The only use of the picture is a design's starting value.
    const designed = structuredClone(state);
    const def = Object.values(designed.components).find((d) => Object.values(d.properties).some((p) => p.type === 'image'))!;
    const prop = Object.entries(def.properties).find(([, p]) => p.type === 'image')![0];
    designed.assets.assets.a_default = image('a_default');
    (def.properties[prop] as { default?: unknown }).default = { assetId: 'a_default', alt: '' };
    expect(imageUses(designed, 'a_default')).toEqual([
      expect.objectContaining({ place: expect.objectContaining({ definitionId: def.id }) })
    ]);
    expect(contentModeRefusal(inContentMode(designed), [replace('a_default')])?.message).toMatch(/^That changes the site’s design\./);
    // Shown on a page too, it is used more than once.
    const both = structuredClone(designed);
    (both.pages[owner.id].nodes[once] as ImageNode).image = { assetId: 'a_default', alt: 'Both' };
    expect(contentModeRefusal(inContentMode(both), [replace('a_default')])?.message).toMatch(/more than one place/);
    const video = structuredClone(state);
    video.assets.assets.a_clip = {
      ...image('a_clip'),
      kind: 'video',
      mime: 'video/mp4',
      file: 'static/assets/a_clip-1a2b3c4d.mp4'
    } as AssetRecord;
    expect(contentModeRefusal(inContentMode(video), [{ type: 'asset.replace', assetId: 'a_clip', withAssetId: 'a_clip' }])).not.toBeNull();
  });
});

describe('Find and Replace in Content mode', () => {
  /** The business starter's features grid, and the first card's title as Home shows it. */
  function cards() {
    const state = createStarterState('business', 'Handoff', false);
    const home = state.pages[state.site.homePageId];
    const node = Object.values(home.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.features.grid'
    )!;
    const items = (
      Array.isArray(node.props.items) ? node.props.items : state.components[node.definitionId].properties.items.default
    ) as Array<{ id: string; title: string }>;
    return { state, owner: { kind: 'page' as const, id: home.id }, nodeId: node.id, item: items[0] };
  }

  it('saves a card title replaced as a patch of its row, as the Inspector saves it', async () => {
    const { state, owner, nodeId, item } = cards();
    const matches = findContent(state, item.title, { limit: 50 }).filter((m) => m.field.nodeId === nodeId);
    expect(matches.length).toBeGreaterThan(0);
    const plan = planReplace(state, matches.slice(0, 1), 'Planning ahead');
    expect(plan.error).toBeUndefined();
    // Sent as a patch of the card's row, with no single field named.
    const patch = plan.operations.find(
      (o): o is Extract<EditOperation, { type: 'instance.setProp' }> => o.type === 'instance.setProp' && o.itemId !== undefined
    );
    expect(patch).toBeDefined();
    expect(patch!.field).toBeUndefined();
    const content = inContentMode(state);
    expect(
      contentModeRefusal(content, [
        { type: 'instance.setProp', owner, nodeId, prop: 'items', itemId: item.id, field: 'title', value: 'Planning ahead' }
      ])
    ).toBeNull();
    expect(contentModeRefusal(content, plan.operations)).toBeNull();
    const s = await open(state);
    expect(await s.apply({ operations: plan.operations }, { label: 'Replace' })).toMatchObject({ ok: true });
    const saved = (s.state.pages[owner.id].nodes[nodeId] as InstanceNode).props.items as Array<{ id: string; title: string }>;
    expect(saved[0].title).toBe('Planning ahead');
    await s.close();
  });

  it('checks each field of a row patch as it would be checked alone', () => {
    const { state, owner, nodeId, item } = cards();
    const content = inContentMode(state);
    const patch = (value: Record<string, unknown>): EditOperation => ({
      type: 'instance.setProp',
      owner,
      nodeId,
      prop: 'items',
      itemId: item.id,
      value
    });
    expect(contentModeRefusal(content, [patch({ title: 'Planning ahead' })])).toBeNull();
    // A field sent back as the card shows it changes nothing.
    expect(contentModeRefusal(content, [patch({ title: 'Planning ahead', icon: (item as Record<string, unknown>).icon })])).toBeNull();
    // A design field changed, or the words cleared, is refused as it would be alone.
    expect(contentModeRefusal(content, [patch({ title: 'Planning ahead', icon: 'star-of-nowhere' })])?.message).toMatch(
      /part of the design/
    );
    expect(contentModeRefusal(content, [patch({ title: ' ' })])?.message).toMatch(/clearing them/);
    expect(contentModeRefusal(content, [patch({})])).not.toBeNull();
    // A field sent empty is a change, never one sent back as it was.
    expect(contentModeRefusal(content, [patch({ title: 'Planning ahead', icon: undefined })])).not.toBeNull();
    expect(contentModeRefusal(content, [patch({ nowhere: 'x' })])).not.toBeNull();
  });
});

describe('A lone ">" in rich text', () => {
  it('is kept as text, as "-" and "###" alone are', () => {
    expect(parseRichText('>', { markdown: true })).toEqual([{ type: 'p', spans: [{ text: '>' }] }]);
    expect(parseRichText('  >  ', { markdown: true })).toEqual([{ type: 'p', spans: [{ text: '>' }] }]);
    // A quote is still a quote, with or without a space, and one starting with a break keeps it.
    expect(parseRichText('> Said', { markdown: true })).toEqual([{ type: 'blockquote', spans: [{ text: 'Said' }] }]);
    expect(parseRichText('>Said', { markdown: true })).toEqual([{ type: 'blockquote', spans: [{ text: 'Said' }] }]);
    expect(parseRichText('>\\\nSaid', { markdown: true })).toEqual([{ type: 'blockquote', spans: [{ text: '\nSaid' }] }]);
    // The toolbar reads it as the parser does: no quote to take off.
    expect(blockState({ text: '>', start: 0, end: 1 })).toBeNull();
    expect(blockState({ text: '>  ', start: 0, end: 3 })).toBeNull();
    expect(blockState({ text: '> Said', start: 0, end: 6 })).toBe('blockquote');
  });

  it('is saved as text when it replaces rich text in Content mode', async () => {
    const state = createStarterState('business', 'Handoff', false);
    const home = state.pages[state.site.homePageId];
    const found = Object.values(home.nodes)
      .filter((n): n is InstanceNode => n.kind === 'instance')
      .flatMap((n) =>
        Object.entries(state.components[n.definitionId].properties)
          .filter(([, p]) => p.type === 'richtext')
          .map(([prop]) => ({ n, prop }))
      )[0];
    expect(found).toBeDefined();
    const s = await open(state);
    const op: EditOperation = {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home.id },
      nodeId: found.n.id,
      prop: found.prop,
      value: '>'
    };
    expect(await s.apply({ operations: [op] }, { label: 'Edit' })).toMatchObject({ ok: true });
    expect((s.state.pages[home.id].nodes[found.n.id] as InstanceNode).props[found.prop]).toEqual([{ type: 'p', spans: [{ text: '>' }] }]);
    // A quote is still saved as one, and a marker with only a break after it, which saves as nothing, clears the text.
    expect(await s.apply({ operations: [{ ...op, value: '> Said' }] }, { label: 'Edit' })).toMatchObject({ ok: true });
    expect((s.state.pages[home.id].nodes[found.n.id] as InstanceNode).props[found.prop]).toEqual([
      { type: 'blockquote', spans: [{ text: 'Said' }] }
    ]);
    expect(await s.apply({ operations: [{ ...op, value: '>\\' }] }, { label: 'Edit' })).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    await s.close();
  });
});
