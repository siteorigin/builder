/**
 * Issue #4223: the author puts library images into named groups of their own. A group is a name each image in it
 * carries; adding, taking out, renaming and removing are each one change, never remove an image, are saved with the
 * project and undone like other Assets changes, and never reach the website.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeTool, type ToolHost } from '@agent/tools';
import {
  addToGroupOps,
  assetGroups,
  cleanGroupName,
  groupKey,
  groupNameProblem,
  groupsOf,
  inGroup,
  removeFromGroupOps,
  removeGroupOps,
  renameGroupOps,
  renameGroupProblem
} from '@shared/asset-groups';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { websitePrint } from '../../src/main/later-edits';
import { libraryAsShipped } from '../../src/main/publication';
import { assetSearchText } from '../../src/main/project/asset-files';

const image = (id: string, name: string, groups?: string[]): AssetRecord => ({
  id,
  name,
  file: `static/assets/${id.replace(/_/g, '-')}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(groups ? { groups } : {})
});

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const set = (assetId: string, groups: string[]): EditOperation => ({ type: 'asset.update', assetId, groups });

function library(): ProjectState {
  const state = createStarterState('blank', 'Test', false);
  return apply(state, [
    { type: 'asset.add', asset: image('a_kitchen', 'Kitchen') },
    { type: 'asset.add', asset: image('a_lounge', 'Lounge') },
    { type: 'asset.add', asset: image('a_garden', 'Garden') },
    {
      type: 'asset.add',
      asset: { ...image('a_font', 'Inter'), kind: 'font', file: 'static/assets/inter-1a2b3c4d.woff2', mime: 'font/woff2' }
    }
  ]);
}
const images = (s: ProjectState) => Object.values(s.assets.assets).filter((a) => a.kind === 'image');
const groupsOfId = (s: ProjectState, id: string) => s.assets.assets[id].groups;

describe('group names', () => {
  it('are kept tidy and told apart however they are spelled', () => {
    expect(cleanGroupName('  12  High   Street ')).toBe('12 High Street');
    expect(groupKey('Kitchen ')).toBe(groupKey('kitchen'));
    expect(groupNameProblem('   ')).toMatch(/name/);
    expect(groupNameProblem('x'.repeat(61))).toMatch(/60/);
    expect(groupNameProblem('x'.repeat(60))).toBeNull();
    // Nothing to see is no name; one accented letter is one group however it was typed.
    expect(groupNameProblem('\u200b')).toMatch(/name/);
    expect(groupKey('J\u030c')).toBe(groupKey('\u01f0'));
    expect(cleanGroupName('Cafe\u0301')).toBe('Café');
  });

  it('read a hand-edited list as each group once, passing over names no group could have', () => {
    const odd = { ...image('a', 'A'), groups: ['Team', 'team', 'x'.repeat(61), '\u200b', 7, 'Kitchen'] } as unknown as AssetRecord;
    expect(groupsOf(odd)).toEqual(['Team', 'Kitchen']);
    // A change planned from it sends a list the project takes.
    const s = library();
    s.assets.assets.a_kitchen = { ...odd, id: 'a_kitchen' };
    const ops = removeFromGroupOps(images(s), 'kitchen');
    expect(ops).toEqual([set('a_kitchen', ['Team'])]);
    expect(groupsOfId(apply(s, ops), 'a_kitchen')).toEqual(['Team']);
    expect(groupsOf({ groups: 'Team' } as unknown as AssetRecord)).toEqual([]);
    // A list edited past what one image can be in loses no group unasked: the change is refused instead.
    const s2 = library();
    s2.assets.assets.a_kitchen = image(
      'a_kitchen',
      'Kitchen',
      Array.from({ length: 52 }, (_, i) => `Group ${i}`)
    );
    expect(groupsOf(s2.assets.assets.a_kitchen)).toHaveLength(52);
    const fewer = removeFromGroupOps(images(s2), 'group 0');
    expect((fewer[0] as { groups: string[] }).groups).toEqual(Array.from({ length: 51 }, (_, i) => `Group ${i + 1}`));
    expect(() => apply(s2, fewer)).toThrow(/at most 50 groups/);
  });

  it('list each group once with its images counted, in the spelling most of them have', () => {
    const list = assetGroups([
      image('a', 'A', ['Listing 2', 'Team']),
      image('b', 'B', ['listing 2']),
      image('c', 'C', ['Listing 2']),
      image('d', 'D')
    ]);
    expect(list).toEqual([
      { key: 'listing 2', label: 'Listing 2', count: 3 },
      { key: 'team', label: 'Team', count: 1 }
    ]);
    expect(inGroup(image('b', 'B', ['listing 2']), 'listing 2')).toBe(true);
    expect(inGroup(image('d', 'D'), 'listing 2')).toBe(false);
  });
});

describe('planning a change to groups', () => {
  const all = [image('a', 'A', ['Kitchen']), image('b', 'B'), image('c', 'C', ['Kitchen', 'Team'])];

  it('adds images to a group in its own spelling, and leaves those already in it alone', () => {
    expect(addToGroupOps(all, 'kitchen', all)).toEqual([set('b', ['Kitchen'])]);
    expect(addToGroupOps([all[1]], ' Open  day ', all)).toEqual([set('b', ['Open day'])]);
    // An image in other groups keeps them, the new one after.
    expect(addToGroupOps([all[2]], 'Open day', all)).toEqual([set('c', ['Kitchen', 'Team', 'Open day'])]);
  });

  it('takes images out of a group, leaving their other groups', () => {
    expect(removeFromGroupOps(all, 'kitchen')).toEqual([set('a', []), set('c', ['Team'])]);
    expect(removeGroupOps(all, 'team')).toEqual([set('c', ['Kitchen'])]);
    // The groups left keep their order.
    expect(removeFromGroupOps([image('d', 'D', ['One', 'Two', 'Three'])], 'two')).toEqual([set('d', ['One', 'Three'])]);
  });

  it('renames a group on every image in it, and refuses a name another group has', () => {
    expect(renameGroupOps(all, 'kitchen', 'Kitchens')).toEqual([set('a', ['Kitchens']), set('c', ['Kitchens', 'Team'])]);
    // A change of spelling alone is a rename.
    expect(renameGroupProblem(all, 'kitchen', 'KITCHEN')).toBeNull();
    expect(renameGroupOps(all, 'kitchen', 'KITCHEN')).toEqual([set('a', ['KITCHEN']), set('c', ['KITCHEN', 'Team'])]);
    expect(renameGroupProblem(all, 'kitchen', 'team')).toMatch(/already a group named “Team”/);
    expect(renameGroupOps(all, 'kitchen', 'team')).toEqual([]);
    expect(renameGroupProblem(all, 'kitchen', ' ')).toMatch(/name/);
    // The name shown is the most images' spelling: renaming to it still reaches an image spelled otherwise.
    const mixed = [image('a', 'A', ['Team']), image('b', 'B', ['Team']), image('c', 'C', ['TEAM'])];
    expect(assetGroups(mixed)[0].label).toBe('Team');
    expect(renameGroupOps(mixed, 'team', 'Team')).toEqual([set('c', ['Team'])]);
  });
});

describe('groups in the project', () => {
  it('are set, tidied and cleared through asset.update, on images only', () => {
    let s = apply(library(), [set('a_kitchen', ['  Open  day', 'Listing 4'])]);
    expect(groupsOfId(s, 'a_kitchen')).toEqual(['Open day', 'Listing 4']);
    s = apply(s, [set('a_kitchen', [])]);
    expect(s.assets.assets.a_kitchen).not.toHaveProperty('groups');
    expect(() => apply(s, [set('a_kitchen', ['Team', 'team'])])).toThrow(/only once/);
    expect(() => apply(s, [set('a_kitchen', [' '])])).toThrow(/name/);
    expect(() => apply(s, [set('a_kitchen', ['x'.repeat(61)])])).toThrow(/60/);
    expect(() => apply(s, [set('a_font', ['Team'])])).toThrow(/only images/);
    // Taking a font out of every group is no change, and allowed.
    expect(apply(s, [set('a_font', [])]).assets.assets.a_font).not.toHaveProperty('groups');
  });

  it('never remove an image: renaming and removing a group leave every image in the library', () => {
    let s = apply(library(), addToGroupOps(images(library()), 'Listing 4', images(library())));
    expect(assetGroups(images(s))).toEqual([{ key: 'listing 4', label: 'Listing 4', count: 3 }]);
    s = apply(s, renameGroupOps(images(s), 'listing 4', 'Sold'));
    expect(assetGroups(images(s))).toEqual([{ key: 'sold', label: 'Sold', count: 3 }]);
    s = apply(s, removeGroupOps(images(s), 'sold'));
    expect(assetGroups(images(s))).toEqual([]);
    expect(Object.keys(s.assets.assets).sort()).toEqual(['a_font', 'a_garden', 'a_kitchen', 'a_lounge']);
  });

  it('never reach the website: grouping leaves what was published as it was', () => {
    const s = library();
    expect(websitePrint(apply(s, [set('a_kitchen', ['Listing 4'])]))).toEqual(websitePrint(s));
  });

  it('are left out of a publication’s library, and never keep a file a group is named like', async () => {
    const grouped = apply(library(), [set('a_kitchen', ['Listing 4'])]);
    const s = { ...grouped, site: { ...grouped.site, socialImage: 'a_kitchen' } };
    const dir = mkdtempSync(join(tmpdir(), 'so-groups-pub-'));
    try {
      const shipped = await libraryAsShipped(dir, s);
      expect(shipped.assets.assets.a_kitchen).toBeDefined();
      expect(shipped.assets.assets.a_kitchen).not.toHaveProperty('groups');
      // An editable project handed over keeps them, as it keeps the image's note.
      expect((await libraryAsShipped(dir, s, { keepGroups: true })).assets.assets.a_kitchen.groups).toEqual(['Listing 4']);
      // A list edited by hand into another shape goes too.
      const odd = {
        ...s,
        assets: { ...s.assets, assets: { ...s.assets.assets, a_kitchen: { ...s.assets.assets.a_kitchen, groups: null } } }
      };
      expect((await libraryAsShipped(dir, odd as unknown as ProjectState)).assets.assets.a_kitchen).not.toHaveProperty('groups');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // A group named like another image's file: that file is no one's for the search for imported files.
    const named = apply(library(), [set('a_kitchen', ['a-lounge-1a2b3c4d.jpg'])]);
    const text = assetSearchText(JSON.stringify({ schemaVersion: 1, assets: { a_kitchen: named.assets.assets.a_kitchen } }))!.text;
    expect(text).not.toContain('a-lounge-1a2b3c4d.jpg');
  });
});

describe('the assistant and groups', () => {
  const host = (state: ProjectState, applied: EditOperation[][]) =>
    ({
      state: () => state,
      revision: () => 0,
      diagnostics: () => [],
      apply: async (operations: EditOperation[]) => (applied.push(operations), { ok: true, revision: 1 })
    }) as unknown as ToolHost;

  it('sees which groups an image is in, finds images by their group, and can set them', async () => {
    const state = apply(library(), [set('a_kitchen', ['Listing 4'])]);
    const found = await executeTool('search_assets', JSON.stringify({ query: 'listing 4' }), host(state, []), 'c1');
    const assets = (found.content as unknown as { assets: Array<{ assetId: string; groups?: string[] }> }).assets;
    expect(assets.map((a) => a.assetId)).toEqual(['a_kitchen']);
    expect(assets[0].groups).toEqual(['Listing 4']);
    const applied: EditOperation[][] = [];
    const r = await executeTool(
      'apply_operations',
      JSON.stringify({ expectedRevision: 0, operations: [set('a_lounge', ['Listing 4'])] }),
      host(state, applied),
      'c2'
    );
    expect(r.ok).toBe(true);
    expect(applied).toEqual([[set('a_lounge', ['Listing 4'])]]);
  });
});

describe('groups in a saved project', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const onDisk = (dir: string) =>
    (JSON.parse(readFileSync(join(dir, 'siteorigin', 'assets.json'), 'utf8')) as { assets: Record<string, AssetRecord> }).assets;

  it('survive saving and reopening, and one change to many images is one step Undo takes back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-groups-'));
    dirs.push(dir);
    const first = await ProjectSession.create(dir, library());
    const all = images(first.state);
    expect((await first.apply({ operations: addToGroupOps(all, 'Listing 4', all) }, { label: 'Add to group', source: 'user' })).ok).toBe(
      true
    );
    await first.close();

    const s = await ProjectSession.open(dir, 'test');
    try {
      expect(onDisk(dir).a_garden.groups).toEqual(['Listing 4']);
      expect(assetGroups(images(s.state))).toEqual([{ key: 'listing 4', label: 'Listing 4', count: 3 }]);
      const renamed = await s.apply(
        { operations: renameGroupOps(images(s.state), 'listing 4', 'Sold'), expectedRevision: s.revision },
        { label: 'Rename group', source: 'user' }
      );
      expect(renamed.ok).toBe(true);
      expect(assetGroups(images(s.state))).toEqual([{ key: 'sold', label: 'Sold', count: 3 }]);
      expect((await s.undo()).ok).toBe(true);
      expect(assetGroups(images(s.state))).toEqual([{ key: 'listing 4', label: 'Listing 4', count: 3 }]);
      expect(onDisk(dir).a_kitchen.groups).toEqual(['Listing 4']);
      expect((await s.redo()).ok).toBe(true);
      expect(onDisk(dir).a_kitchen.groups).toEqual(['Sold']);
      // A change planned against an older project is refused rather than undoing what came after.
      const stale = await s.apply(
        { operations: removeGroupOps(images(s.state), 'sold'), expectedRevision: s.revision - 1 },
        { label: 'Remove group', source: 'user' }
      );
      expect(stale.ok).toBe(false);
      expect(assetGroups(images(s.state))).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  it('can be changed in Content mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-groups-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, library());
    try {
      expect(await s.setEditingMode('content')).toMatchObject({ ok: true });
      expect((await s.apply({ operations: [set('a_kitchen', ['Team'])] }, { label: 'Add to group', source: 'user' })).ok).toBe(true);
      expect(groupsOfId(s.state, 'a_kitchen')).toEqual(['Team']);
    } finally {
      await s.close();
    }
  });
});
