import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { contentModeRefusal } from '@pipeline/content-mode';
import { altFillUses } from '@engine/alt-fill';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, OwnerRef, ProjectState } from '@shared/types';

/**
 * Issue #4266: alt text a bulk run wrote and the author accepted becomes the image's suggestion and fills each of its
 * uses that has none of its own and isn't decorative, so their missing alt text warnings clear, in one edit.
 */

const image = (id: string, altSuggestion?: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(altSuggestion !== undefined ? { altSuggestion } : {})
});

const TEXT = 'A potter shaping a bowl at the wheel';

/** Pictures on the home page (blank, decorative, described, locked), a post's text, a featured image and a component's start. */
function studio() {
  const base = createStarterState('business', 'Harbour Studio', false);
  const home = base.site.homePageId;
  const owner: OwnerRef = { kind: 'page', id: home };
  let r = applyOperations(base, [
    { type: 'asset.add', asset: image('a_wheel') },
    { type: 'asset.add', asset: image('a_kiln') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section', newNodeId: 'n_sec' } as EditOperation,
    { type: 'node.insert', owner, parentId: null, index: 1, componentId: 'layout.section', newNodeId: 'n_locked' } as EditOperation,
    { type: 'component.create', definitionId: 'proj.card-a1b2c', name: 'Card' }
  ]);
  const pic = (parentId: string, id: string) =>
    ({ type: 'node.insert', owner, parentId, slot: 'content', primitive: 'image', newNodeId: id }) as EditOperation;
  r = applyOperations(r.state, [pic('n_sec', 'n_blank'), pic('n_sec', 'n_deco'), pic('n_sec', 'n_own'), pic('n_locked', 'n_kept')]);
  const set = (nodeId: string, value: Record<string, unknown>) =>
    ({ type: 'node.setContent', owner, nodeId, field: 'image', value }) as EditOperation;
  r = applyOperations(r.state, [
    set('n_blank', { assetId: 'a_wheel', alt: '' }),
    set('n_deco', { assetId: 'a_wheel', alt: '', decorative: true }),
    set('n_own', { assetId: 'a_wheel', alt: 'Our own words' }),
    set('n_kept', { assetId: 'a_wheel', alt: '' }),
    { type: 'node.setLocked', owner, nodeId: 'n_locked', locked: true },
    {
      type: 'collection.create',
      collectionId: 'journal',
      kind: 'structured',
      singularName: 'Story',
      route: '/journal/'
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_one',
      title: 'Firing day',
      draft: false,
      featuredImage: 'a_wheel',
      body: ['Before.', { type: 'image', assetId: 'a_wheel', alt: '' }, { type: 'image', assetId: 'a_wheel', alt: 'Kept' }]
    } as unknown as EditOperation
  ]);
  // A component of the site's own whose picture starts as the wheel with no words, and a copy on the page showing it.
  const state = structuredClone(r.state);
  state.components['proj.card-a1b2c'].properties = {
    photo: { type: 'image', label: 'Photo', default: { assetId: 'a_wheel', alt: '' } }
  } as never;
  const placed = applyOperations(state, [
    {
      type: 'node.insert',
      owner,
      parentId: 'n_sec',
      slot: 'content',
      definitionId: 'proj.card-a1b2c',
      newNodeId: 'n_card'
    } as EditOperation
  ]).state;
  return { state: placed, owner };
}

const missing = (s: ProjectState) =>
  validateState(s)
    .filter((d) => d.code === 'ALT_MISSING')
    .map((d) => ('nodeId' in d && d.nodeId) || ('site' in d && d.site) || d.message);

describe('filling alt text written with AI into an image and its blank uses (#4266)', () => {
  it('lists each blank use with how it takes the text, leaving decorative and described ones out', () => {
    const { state, owner } = studio();
    const uses = altFillUses(state, 'a_wheel').map((u) => [JSON.stringify(u.place.path), u.how, 'collectionId' in u.place]);
    expect(uses).toEqual(
      expect.arrayContaining([
        [JSON.stringify(['image']), 'fill', false],
        [JSON.stringify(['photo', 'default']), 'fill', false],
        [JSON.stringify(['featuredImage']), 'follows', true],
        [JSON.stringify(['body', 1]), 'fill', true]
      ])
    );
    // The page's blank picture is filled, the locked one only listed.
    const page = altFillUses(state, 'a_wheel').filter((u) => 'owner' in u.place && u.place.owner.id === owner.id);
    expect(page.map((u) => ['nodeId' in u.place && u.place.nodeId, u.how])).toEqual([
      ['n_blank', 'fill'],
      ['n_kept', 'locked']
    ]);
    expect(uses).toHaveLength(5);
  });

  it('sets the suggestion as checked, fills the blank uses, and clears their warnings', () => {
    const { state } = studio();
    const before = missing(state);
    expect(before).toEqual(expect.arrayContaining(['n_blank', 'n_kept', 'n_card']));
    const r = applyOperations(state, [{ type: 'asset.fillAlt', assetId: 'a_wheel', alt: `  ${TEXT}  `, hash: 'hash-a_wheel' }]);
    const s = r.state;
    expect(r.results[0]).toEqual({ filled: 3 });
    expect(s.assets.assets.a_wheel.altSuggestion).toBe(TEXT);
    expect(s.assets.assets.a_wheel.altSuggestionUnchecked).toBeUndefined();
    const nodes = s.pages[s.site.homePageId].nodes as Record<string, { image?: unknown }>;
    expect(nodes.n_blank.image).toEqual({ assetId: 'a_wheel', alt: TEXT });
    expect(nodes.n_deco.image).toEqual({ assetId: 'a_wheel', alt: '', decorative: true });
    expect(nodes.n_own.image).toEqual({ assetId: 'a_wheel', alt: 'Our own words' });
    // A locked element is left as it is: its author unlocks it to change it.
    expect(nodes.n_kept.image).toEqual({ assetId: 'a_wheel', alt: '' });
    expect((s.components['proj.card-a1b2c'].properties.photo as { default: unknown }).default).toEqual({ assetId: 'a_wheel', alt: TEXT });
    const entry = s.collections.journal.entries.en_one;
    expect(entry.body[1]).toEqual({ type: 'image', assetId: 'a_wheel', alt: TEXT });
    expect(entry.body[2]).toEqual({ type: 'image', assetId: 'a_wheel', alt: 'Kept' });
    // The featured image shows the suggestion with no words of its own: nothing is written into it.
    expect(entry.featuredImageAlt).toBeUndefined();
    expect(missing(s)).toEqual(['n_kept']);
  });

  it('leaves a component’s starting picture as it is while any copy of it is locked', () => {
    const { state, owner } = studio();
    const locked = applyOperations(state, [{ type: 'node.setLocked', owner, nodeId: 'n_card', locked: true } as EditOperation]).state;
    expect(altFillUses(locked, 'a_wheel').find((u) => 'definitionId' in u.place)?.how).toBe('locked');
    const r = applyOperations(locked, [{ type: 'asset.fillAlt', assetId: 'a_wheel', alt: TEXT }]);
    expect(r.results[0]).toEqual({ filled: 2 });
    expect((r.state.components['proj.card-a1b2c'].properties.photo as { default: unknown }).default).toEqual({
      assetId: 'a_wheel',
      alt: ''
    });
  });

  it('leaves it as it is too when the locked copy is inside another component placed locked', () => {
    const { state, owner } = studio();
    const wrapped = applyOperations(state, [
      { type: 'component.create', definitionId: 'proj.wrap-d4e5f', name: 'Wrap' } as EditOperation
    ]).state;
    const tree = wrapped.components['proj.wrap-d4e5f'].tree!;
    const inner = applyOperations(wrapped, [
      {
        type: 'node.insert',
        owner: { kind: 'component', id: 'proj.wrap-d4e5f' },
        parentId: tree.rootIds[0] ?? null,
        index: 0,
        definitionId: 'proj.card-a1b2c',
        newNodeId: 'n_inner'
      } as EditOperation,
      { type: 'node.insert', owner, parentId: null, index: 0, definitionId: 'proj.wrap-d4e5f', newNodeId: 'n_wrap' } as EditOperation
    ]).state;
    expect(altFillUses(inner, 'a_wheel').find((u) => 'definitionId' in u.place)?.how).toBe('fill');
    const locked = applyOperations(inner, [{ type: 'node.setLocked', owner, nodeId: 'n_wrap', locked: true } as EditOperation]).state;
    expect(altFillUses(locked, 'a_wheel').find((u) => 'definitionId' in u.place)?.how).toBe('locked');
  });

  it('leaves an image described, removed or changed while the run worked as the author has it, and fills the rest', () => {
    const { state } = studio();
    const described = applyOperations(state, [{ type: 'asset.update', assetId: 'a_wheel', altSuggestion: 'The author’s words' }]).state;
    const r = applyOperations(described, [
      { type: 'asset.fillAlt', assetId: 'a_wheel', alt: TEXT },
      { type: 'asset.fillAlt', assetId: 'a_gone', alt: TEXT },
      { type: 'asset.fillAlt', assetId: 'a_kiln', alt: 'A brick kiln', hash: 'hash-a_kilm' },
      { type: 'asset.fillAlt', assetId: 'a_kiln', alt: 'A brick kiln' }
    ]);
    expect(r.results).toEqual([{ skipped: 'described' }, { skipped: 'removed' }, { skipped: 'changed' }, { filled: 0 }]);
    expect(r.state.assets.assets.a_wheel.altSuggestion).toBe('The author’s words');
    const nodes = r.state.pages[r.state.site.homePageId].nodes as Record<string, { image?: unknown }>;
    expect(nodes.n_blank.image).toEqual({ assetId: 'a_wheel', alt: '' });
    expect(r.state.assets.assets.a_kiln.altSuggestion).toBe('A brick kiln');
  });

  it('is content in Content mode, unless it would change a component’s starting picture', () => {
    const { state } = studio();
    const content = (s: ProjectState) => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' as const } });
    const op: EditOperation = { type: 'asset.fillAlt', assetId: 'a_wheel', alt: TEXT };
    expect(contentModeRefusal(content(state), [op])).toMatchObject({ message: expect.stringContaining('design') });
    const plain = structuredClone(state);
    delete (plain.components['proj.card-a1b2c'].properties as Record<string, unknown>).photo;
    expect(contentModeRefusal(content(plain), [op])).toBeNull();
    // One the edit would leave as it is (described just before it, in the same batch) changes nothing, so is allowed.
    expect(contentModeRefusal(content(state), [{ type: 'asset.update', assetId: 'a_wheel', altSuggestion: 'Mine' }, op])).toBeNull();
  });

  it('refuses empty text', () => {
    const { state } = studio();
    expect(() => applyOperations(state, [{ type: 'asset.fillAlt', assetId: 'a_wheel', alt: '   ' }])).toThrow();
  });
});

/**
 * Issue #4269: alt text written automatically for a picture still waiting for it (AssetRecord.altPending) stays
 * unchecked, fills the blank uses but never a component's starting picture, and is left out once the author has edited
 * the suggestion, even back to none.
 */
describe('alt text written automatically for a waiting picture (#4269)', () => {
  const waiting = (state: ProjectState) => {
    const next = structuredClone(state);
    next.assets.assets.a_wheel.altPending = true;
    return next;
  };
  const AUTO: EditOperation = { type: 'asset.fillAlt', assetId: 'a_wheel', alt: TEXT, hash: 'hash-a_wheel', pending: true };

  it('writes the words unchecked into the image and its blank uses, and the picture stops waiting', () => {
    const { state } = studio();
    const r = applyOperations(waiting(state), [AUTO]);
    expect(r.results[0]).toEqual({ filled: 2 });
    const a = r.state.assets.assets.a_wheel;
    expect(a).toMatchObject({ altSuggestion: TEXT, altSuggestionUnchecked: true });
    expect(a.altPending).toBeUndefined();
    const nodes = r.state.pages[r.state.site.homePageId].nodes as Record<string, { image?: unknown }>;
    expect(nodes.n_blank.image).toEqual({ assetId: 'a_wheel', alt: TEXT });
    expect(nodes.n_kept.image).toEqual({ assetId: 'a_wheel', alt: '' });
    expect(r.state.collections.journal.entries.en_one.body[1]).toEqual({ type: 'image', assetId: 'a_wheel', alt: TEXT });
    // A component's starting picture is its design: left to the author.
    expect((r.state.components['proj.card-a1b2c'].properties.photo as { default: unknown }).default).toEqual({
      assetId: 'a_wheel',
      alt: ''
    });
    // So it is content in Content mode, whatever the picture is the start of.
    const content = (s: ProjectState) => ({ ...s, manifest: { ...s.manifest, editingMode: 'content' as const } });
    expect(contentModeRefusal(content(waiting(state)), [AUTO])).toBeNull();
  });

  it('leaves a picture no longer waiting as it is: its suggestion written, changed or removed meanwhile', () => {
    const { state } = studio();
    for (const words of ['The author’s words', '']) {
      const edited = applyOperations(waiting(state), [{ type: 'asset.update', assetId: 'a_wheel', altSuggestion: words }]).state;
      expect(edited.assets.assets.a_wheel.altPending).toBeUndefined();
      const r = applyOperations(edited, [AUTO]);
      expect(r.results[0]).toEqual({ skipped: 'described' });
      expect(r.state.assets.assets.a_wheel.altSuggestion).toBe(words);
      expect(r.state.assets.assets.a_wheel.altSuggestionUnchecked).toBeUndefined();
    }
    // Another edit of the picture (its name) keeps it waiting.
    const renamed = applyOperations(waiting(state), [{ type: 'asset.update', assetId: 'a_wheel', name: 'Wheel' }]).state;
    expect(renamed.assets.assets.a_wheel.altPending).toBe(true);
    // Its file replaced meanwhile: the words describe another picture.
    expect(applyOperations(waiting(state), [{ ...AUTO, hash: 'hash-other' }]).results[0]).toEqual({ skipped: 'changed' });
  });

  it('with no words (a decorative verdict, or a picture the assistant described) only ends the wait', () => {
    const { state } = studio();
    const r = applyOperations(waiting(state), [{ ...AUTO, alt: '' }]);
    expect(r.results[0]).toEqual({ filled: 0 });
    expect(r.state.assets.assets.a_wheel.altPending).toBeUndefined();
    expect(r.state.assets.assets.a_wheel.altSuggestion).toBeUndefined();
    expect(r.state.assets.assets.a_wheel.altSuggestionUnchecked).toBeUndefined();
    const nodes = r.state.pages[r.state.site.homePageId].nodes as Record<string, { image?: unknown }>;
    expect(nodes.n_blank.image).toEqual({ assetId: 'a_wheel', alt: '' });
    // Its file replaced meanwhile, the verdict was of another picture: it keeps waiting.
    expect(applyOperations(waiting(state), [{ ...AUTO, alt: '', hash: 'hash-other' }]).results[0]).toEqual({ skipped: 'changed' });
  });

  it('names the file it describes, and a bulk run’s accepted words end the wait too', () => {
    const { state } = studio();
    expect(() => applyOperations(waiting(state), [{ ...AUTO, hash: undefined }])).toThrow(/names the file/);
    const bulk = applyOperations(waiting(state), [{ type: 'asset.fillAlt', assetId: 'a_wheel', alt: TEXT }]).state.assets.assets.a_wheel;
    expect(bulk.altPending).toBeUndefined();
    expect(bulk.altSuggestionUnchecked).toBeUndefined();
  });

  it('only a picture with no words of its own can be added waiting for them', () => {
    const { state } = studio();
    const add = (asset: AssetRecord) => () => applyOperations(state, [{ type: 'asset.add', asset }]);
    expect(add({ ...image('a_new'), altPending: true })).not.toThrow();
    expect(add({ ...image('a_new', 'Words'), altPending: true })).toThrow(/no alt text to wait for/);
    expect(
      add({ ...image('a_doc'), kind: 'document', mime: 'application/pdf', file: 'static/assets/a-1a2b3c4d.pdf', altPending: true })
    ).toThrow();
  });
});
