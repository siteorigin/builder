/**
 * Adopting a design variation in a project (#5177, src/main/project/session-adopt.ts): a branch's design reviewed
 * against the site on the canvas, then its whole design or what was picked of it applied as one History step of the
 * open conversation's branch, with the media a picked section shows, while every branch adopted from keeps its head.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listedStyleChanges, VARIATION_STALE, type VariationReview } from '@shared/variation-adopt';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import type { BranchState, HistoryFile } from '../../src/main/project/session-types';
import { usableDesignStates } from '../../src/main/project/design-state';
import { readProject } from '../../src/main/project/documents';
import {
  CANVAS_ELSEWHERE,
  CHAT_MOVED,
  caseOnlyFile,
  commonBase,
  caseOnlyOnDisk,
  sectionLinkBroken,
  variationStamp
} from '../../src/main/project/session-adopt';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const heads = (dir: string) =>
  (
    JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
      branches?: Record<string, { base: string | null; head: string | null }>;
    }
  ).branches ?? {};
const chatFile = (dir: string, id: string) => {
  mkdirSync(join(dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
  writeFileSync(join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`), JSON.stringify({ id, title: id, createdAt: '', messages: [] }));
};
async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
}
const FILES = ['shore-1a2b3c4d.png', 'shore-1a2b3c4d-480w.png'];
const shore: AssetRecord = {
  id: 'a_shore',
  name: 'shore',
  file: `static/assets/${FILES[0]}`,
  mime: 'image/png',
  bytes: 1000,
  hash: '1a2b3c4d',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  variants: [{ width: 480, file: `static/assets/${FILES[1]}` }]
};

/** Open conversation `id` as the conversation store does, with no request going: its design goes on the site. */
async function checkout(s: ProjectSession, id: string) {
  if (!(await s.checkoutBranch(id, { title: id, running: null }))) throw new Error('The open was overtaken.');
}

/**
 * A project open on conversation c_a, with two branches forked from it: c_b, whose design has a new brand and accent
 * colour, and c_c, whose Home has a new first section showing an imported image. The canvas is c_a's design again.
 */
async function variations() {
  const dir = mkdtempSync(join(tmpdir(), 'so-adopt-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Coast', false));
  open.push(s);
  for (const id of ['c_a', 'c_b', 'c_c']) chatFile(dir, id);
  mkdirSync(join(dir, 'static/assets'), { recursive: true });
  for (const f of FILES) writeFileSync(join(dir, 'static/assets', f), Buffer.alloc(1000, 1));
  const home = s.state.site.homePageId;
  await s.ownBranch('c_a');
  await ok(s.apply({ operations: [{ type: 'site.update', name: 'Coast' }] }, { label: 'Rename site' }));
  for (const child of ['c_b', 'c_c']) {
    const start = await s.forkStart('c_a');
    await s.forkRecord(start, 'c_a', child, null, null);
  }
  // Each branch is changed with its own design on the site, as opening its conversation puts it there (#5170).
  await checkout(s, 'c_b');
  await ok(
    s.apply(
      {
        operations: [
          { type: 'token.set', tokenId: 'color.brand', value: '#0b3d2e' },
          { type: 'token.set', tokenId: 'color.accent', value: '#e07a1f' }
        ]
      },
      { label: 'Bold colours' }
    )
  );
  await checkout(s, 'c_c');
  const owner = { kind: 'page' as const, id: home };
  const section: EditOperation[] = [
    { type: 'asset.add', asset: shore },
    { type: 'node.insert', owner, parentId: null, index: 0, newNodeId: 'n_shore', componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: 'n_shore', slot: 'content', newNodeId: 'n_shorepic', primitive: 'image' },
    { type: 'node.setContent', owner, nodeId: 'n_shorepic', field: 'image', value: { assetId: 'a_shore', alt: 'The shore' } }
  ];
  await ok(s.apply({ operations: section }, { label: 'Shore section' }));
  await checkout(s, 'c_a');
  expect(s.state.tokens.overrides['color.brand']).not.toBe('#0b3d2e');
  expect(s.state.assets.assets.a_shore).toBeUndefined();
  return { dir, s, home };
}

/** The review of `from`'s design into c_a, which must be one. */
async function review(s: ProjectSession, from: string) {
  const r: VariationReview = await s.reviewVariation(from, 'c_a');
  if (!r.ok) throw new Error(r.message);
  return r;
}

describe('adopting a design variation (#5177)', () => {
  it('reviews what applying a branch would change on the canvas, and changes nothing', async () => {
    const { dir, s } = await variations();
    const before = { revision: s.revision, heads: heads(dir) };
    const r = await review(s, 'c_b');
    expect(r.stamp).toEqual({ conversationId: 'c_b', into: 'c_a', head: heads(dir).c_b.head, revision: s.revision });
    expect(r.diff.tokens.color.map((t) => t.id).sort()).toEqual(expect.arrayContaining(['color.accent', 'color.brand']));
    expect(r.diff.pages).toEqual([]);
    expect(r.otherTheme).toBeUndefined();
    // Picking can take all of it: the section's image comes with its page too (#5407).
    expect(r.wholeOnly).toEqual([]);
    expect((await review(s, 'c_c')).wholeOnly).toEqual([]);
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
    expect(await s.reviewVariation('c_a', 'c_a')).toEqual({ ok: false, message: 'That design is the one on the canvas.' });
    expect(await s.reviewVariation('c_nope', 'c_a')).toEqual({ ok: false, message: 'That design is no longer in this project.' });
  });

  it('names in the review what only the whole design changes, into the open branch, changing nothing (#5407)', async () => {
    const { dir, s } = await variations();
    await checkout(s, 'c_b');
    await ok(
      s.apply({ operations: [{ type: 'site.update', globalCss: '.so-button { border-radius: 0; }' }] }, { label: 'Square buttons' })
    );
    await checkout(s, 'c_a');
    const before = { revision: s.revision, heads: heads(dir) };
    const r = await review(s, 'c_b');
    expect(r.stamp.into).toBe('c_a');
    expect(r.diff.globalCss).toBe(true);
    expect(r.wholeOnly).toEqual([{ kind: 'globalCss' }]);
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
  });

  it('picks a colour from one branch, then a section from another with its image, each one step that leaves both branches as they were', async () => {
    const { dir, s, home } = await variations();
    const { c_b, c_c } = heads(dir);
    const accent = s.state.tokens.overrides['color.accent'];

    const colours = await s.adoptVariation((await review(s, 'c_b')).stamp, { tokens: ['color.brand'] }, 'Bold');
    expect(colours).toMatchObject({ ok: true, revision: s.revision, carried: { components: [], media: [], styles: [] } });
    expect(s.state.tokens.overrides['color.brand']).toBe('#0b3d2e');
    expect(s.state.tokens.overrides['color.accent']).toEqual(accent);
    // The open conversation's branch moved to the canvas, and no other.
    const afterColours = heads(dir);
    expect(afterColours.c_b).toEqual(c_b);
    expect(afterColours.c_c).toEqual(c_c);

    const shoreSection = await s.adoptVariation(
      (await review(s, 'c_c')).stamp,
      { sections: [{ pageId: home, sectionId: 'n_shore' }] },
      'Shore'
    );
    // The section's component wasn't in this design yet (the starter places none), so it came too.
    expect(shoreSection).toMatchObject({ ok: true, carried: { media: ['shore'], components: ['Section'], styles: [] } });
    expect(s.state.pages[home].rootIds[0]).toBe('n_shore');
    expect(s.state.assets.assets.a_shore).toEqual(shore);
    // The colour picked from the other branch is still there.
    expect(s.state.tokens.overrides['color.brand']).toBe('#0b3d2e');
    const now = heads(dir);
    expect(now.c_b).toEqual(c_b);
    expect(now.c_c).toEqual(c_c);
    expect(now.c_a.head).not.toBe(afterColours.c_a.head);

    // Each was one step, and one Undo takes back the section and its image, leaving the colour.
    const labels = s.historyInfo().entries.map((e) => e.label);
    expect(labels.slice(-2)).toEqual(['Apply changes from “Bold”', 'Apply changes from “Shore”']);
    await ok(s.undo());
    expect(s.state.pages[home].rootIds).not.toContain('n_shore');
    expect(s.state.assets.assets.a_shore).toBeUndefined();
    expect(s.state.tokens.overrides['color.brand']).toBe('#0b3d2e');
    expect(heads(dir).c_a.head).toBe(afterColours.c_a.head);
  });

  it('applies a branch’s whole design as one step that Undo takes back', async () => {
    const { dir, s, home } = await variations();
    const before = structuredClone(s.state);
    const { c_c } = heads(dir);
    const r = await s.adoptVariation((await review(s, 'c_c')).stamp, { whole: true }, 'Shore');
    expect(r).toMatchObject({ ok: true });
    expect(r.carried).toBeUndefined();
    expect(s.state.pages[home].rootIds[0]).toBe('n_shore');
    expect(s.state.assets.assets.a_shore).toEqual(shore);
    expect(s.state.manifest).toEqual(before.manifest);
    expect(s.historyInfo().entries.at(-1)?.label).toBe('Apply “Shore” design');
    expect(heads(dir).c_c).toEqual(c_c);
    await ok(s.undo());
    expect(s.state.pages).toEqual(before.pages);
    expect(s.state.assets).toEqual(before.assets);
  });

  it('says nothing changed when the site already has what was picked', async () => {
    const { s } = await variations();
    const r = await review(s, 'c_b');
    const entries = s.historyInfo().entries.length;
    expect(await s.adoptVariation(r.stamp, { tokens: ['color.text'] }, 'Bold')).toEqual({
      ok: true,
      unchanged: true,
      revision: s.revision
    });
    expect(s.historyInfo().entries.length).toBe(entries);
  });

  it('refuses, changing nothing, a review the site, the branch or the open conversation has moved on from', async () => {
    const { dir, s } = await variations();
    const stale = { ok: false, stale: true, message: VARIATION_STALE };
    const r = await review(s, 'c_b');
    const before = { revision: s.revision, heads: heads(dir) };
    expect(await s.adoptVariation({ ...r.stamp, revision: r.stamp.revision - 1 }, { whole: true }, 'Bold')).toEqual(stale);
    expect(await s.adoptVariation({ ...r.stamp, head: '0'.repeat(64) }, { whole: true }, 'Bold')).toEqual(stale);
    // The chat has another conversation open now: nothing lands on c_a's design, and nothing is compared with it.
    await s.ownBranch('c_c');
    expect(await s.adoptVariation(r.stamp, { whole: true }, 'Bold')).toEqual(stale);
    expect(await s.reviewVariation('c_b', 'c_a')).toEqual({ ok: false, message: CHAT_MOVED });
    // c_a open in the chat while the site holds another's design (a request at work in it keeps it there, #5170).
    await s.ownBranch('c_a');
    const owner = s as unknown as { branchOwner: string | null };
    owner.branchOwner = 'c_c';
    expect(await s.adoptVariation(r.stamp, { whole: true }, 'Bold')).toEqual(stale);
    expect(await s.reviewVariation('c_b', 'c_a')).toEqual({ ok: false, message: CANVAS_ELSEWHERE });
    owner.branchOwner = 'c_a';
    expect(await s.reviewVariation('c_a', 'c_a')).toEqual({ ok: false, message: 'That design is the one on the canvas.' });
    // A stamp naming the open conversation as the one adopted from, which no review issues.
    expect(
      await s.adoptVariation({ ...r.stamp, conversationId: 'c_a', head: heads(dir).c_a.head! }, { tokens: ['color.brand'] }, 'A')
    ).toEqual({
      ok: false,
      message: 'That design is the one on the canvas.'
    });
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
  });

  it('takes from a request only a stamp a review could have issued', () => {
    const stamp = { conversationId: 'c_b', into: 'c_a', head: 'a'.repeat(64), revision: 3 };
    expect(variationStamp(stamp)).toEqual(stamp);
    expect(variationStamp({ ...stamp, into: 'c_b' })).toBeNull();
    expect(variationStamp({ ...stamp, head: 'not-a-state' })).toBeNull();
    expect(variationStamp({ ...stamp, conversationId: '../c_b' })).toBeNull();
    expect(variationStamp({ ...stamp, revision: -1 })).toBeNull();
    expect(variationStamp({ ...stamp, revision: 1.5 })).toBeNull();
    expect(variationStamp({ ...stamp, revision: 2 ** 53 })).toBeNull();
    expect(variationStamp({ ...stamp, into: '../c_a' })).toBeNull();
    expect(variationStamp(null)).toBeNull();
  });

  it('says what a pick would bring, or why it can’t be applied, writing nothing', async () => {
    const { dir, s, home } = await variations();
    const r = await review(s, 'c_c');
    const before = { revision: s.revision, heads: heads(dir), entries: s.historyInfo().entries.length };
    expect(await s.checkVariation(r.stamp, { sections: [{ pageId: home, sectionId: 'n_shore' }] }, 'Shore')).toEqual({
      ok: true,
      revision: s.revision,
      carried: { components: ['Section'], media: ['shore'], styles: [] }
    });
    expect(await s.checkVariation(r.stamp, { sections: [{ pageId: home, sectionId: 'n_gone' }] }, 'Shore')).toEqual({
      ok: false,
      message: 'That section isn’t on “Home” in “Shore” now.'
    });
    expect(await s.checkVariation({ ...r.stamp, revision: r.stamp.revision - 1 }, { pages: [home] }, 'Shore')).toMatchObject({
      stale: true
    });
    // Its image's file gone from the project folder since: the same ticks can't be applied now.
    rmSync(join(dir, 'static/assets', FILES[1]));
    expect(await s.checkVariation(r.stamp, { sections: [{ pageId: home, sectionId: 'n_shore' }] }, 'Shore')).toEqual({
      ok: false,
      message: 'What was picked from “Shore” can’t be applied: “shore” is no longer in the project folder.'
    });
    // Put back: asked again, the same ticks can be applied.
    writeFileSync(join(dir, 'static/assets', FILES[1]), Buffer.alloc(1000, 1));
    expect(await s.checkVariation(r.stamp, { sections: [{ pageId: home, sectionId: 'n_shore' }] }, 'Shore')).toMatchObject({ ok: true });
    expect({ revision: s.revision, heads: heads(dir), entries: s.historyInfo().entries.length }).toEqual(before);
    expect(s.state.assets.assets.a_shore).toBeUndefined();
  });

  it('refuses a section whose image is no longer in the project folder, changing nothing', async () => {
    const { dir, s, home } = await variations();
    rmSync(join(dir, 'static/assets', FILES[1]));
    const before = { revision: s.revision, heads: heads(dir) };
    const r = await s.adoptVariation((await review(s, 'c_c')).stamp, { sections: [{ pageId: home, sectionId: 'n_shore' }] }, 'Shore');
    expect(r).toEqual({ ok: false, message: 'What was picked from “Shore” can’t be applied: “shore” is no longer in the project folder.' });
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
    expect(s.state.assets.assets.a_shore).toBeUndefined();
  });

  it('refuses a section whose image the site has the same record of, but not the file', async () => {
    const { dir, s, home } = await variations();
    await ok(s.apply({ operations: [{ type: 'asset.add', asset: shore }] }, { label: 'Import shore' }));
    rmSync(join(dir, 'static/assets', FILES[1]));
    const r = await s.adoptVariation((await review(s, 'c_c')).stamp, { sections: [{ pageId: home, sectionId: 'n_shore' }] }, 'Shore');
    expect(r).toEqual({ ok: false, message: 'What was picked from “Shore” can’t be applied: “shore” is no longer in the project folder.' });
    expect(s.state.pages[home].rootIds).not.toContain('n_shore');
  });

  it('refuses a section whose image is reached through a link, which is never exported', async () => {
    const { dir, s, home } = await variations();
    const gone = { ok: false, message: 'What was picked from “Shore” can’t be applied: “shore” is no longer in the project folder.' };
    const pick = { sections: [{ pageId: home, sectionId: 'n_shore' }] };
    // The file a link to another.
    rmSync(join(dir, 'static/assets', FILES[1]));
    symlinkSync(join(dir, 'static/assets', FILES[0]), join(dir, 'static/assets', FILES[1]));
    expect(await s.adoptVariation((await review(s, 'c_c')).stamp, pick, 'Shore')).toEqual(gone);
    // The folder it is in a link to another folder of the project.
    rmSync(join(dir, 'static/assets'), { recursive: true });
    mkdirSync(join(dir, 'kept'));
    for (const f of FILES) writeFileSync(join(dir, 'kept', f), Buffer.alloc(1000, 1));
    symlinkSync(join(dir, 'kept'), join(dir, 'static/assets'));
    expect(await s.adoptVariation((await review(s, 'c_c')).stamp, pick, 'Shore')).toEqual(gone);
  });

  it('refuses a component whose folder would land in one the project folder has under other capitals', async () => {
    const { dir, s, home } = await variations();
    // In c_c, the shore section places a component of the project's own.
    await checkout(s, 'c_c');
    const owner = { kind: 'page' as const, id: home };
    await ok(
      s.apply(
        {
          operations: [
            { type: 'component.create', definitionId: 'proj.card-ab12c', name: 'Card' },
            { type: 'node.insert', owner, parentId: 'n_shore', slot: 'content', newNodeId: 'n_cardhere', definitionId: 'proj.card-ab12c' }
          ]
        },
        { label: 'Card' }
      )
    );
    await checkout(s, 'c_a');
    // A folder left in the project folder, named as the component's but for its capitals, with no component in it.
    const components = join(dir, 'siteorigin/components');
    rmSync(join(components, 'proj.card-ab12c'), { recursive: true, force: true });
    mkdirSync(join(components, 'PROJ.CARD-AB12C'), { recursive: true });
    writeFileSync(join(components, 'PROJ.CARD-AB12C/notes.txt'), 'Old notes');
    const pick = { sections: [{ pageId: home, sectionId: 'n_shore' }] };
    const before = { revision: s.revision, heads: heads(dir) };
    const refusal = {
      ok: false,
      message:
        'What was picked from “Shore” can’t be applied: the site would save “siteorigin/components/proj.card-ab12c/component.json”, and the project folder has “siteorigin/components/PROJ.CARD-AB12C”, which a disk that doesn’t tell capitals apart takes for the same name, so it would be saved there instead. Rename or remove “siteorigin/components/PROJ.CARD-AB12C” first.'
    };
    const r = await review(s, 'c_c');
    expect(await s.checkVariation(r.stamp, pick, 'Shore')).toEqual(refusal);
    expect(await s.adoptVariation(r.stamp, pick, 'Shore')).toEqual(refusal);
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
    expect(readdirSync(join(components, 'PROJ.CARD-AB12C'))).toEqual(['notes.txt']);
    // Once it is gone, the component comes with the section.
    rmSync(join(components, 'PROJ.CARD-AB12C'), { recursive: true });
    expect(await s.adoptVariation((await review(s, 'c_c')).stamp, pick, 'Shore')).toMatchObject({ ok: true });
    expect(s.state.components['proj.card-ab12c']?.name).toBe('Card');
    // And the project reads back as it was saved.
    expect((await readProject(dir)).state.components['proj.card-ab12c']?.name).toBe('Card');
  });

  it('refuses a pick that leaves a link going to a section the page no longer has, as the pages render', async () => {
    const { dir, s, home } = await variations();
    const about = s.state.site.pageOrder.find((id) => id !== home)!;
    const on = (id: string) => ({ kind: 'page' as const, id });
    // In c_c, another page has a Team section, and the shore section's button goes to it.
    await checkout(s, 'c_c');
    await ok(
      s.apply(
        {
          operations: [
            { type: 'node.insert', owner: on(about), parentId: null, newNodeId: 'n_team', componentId: 'layout.section' },
            { type: 'node.setContent', owner: on(about), nodeId: 'n_team', field: 'anchor', value: 'team' },
            { type: 'node.insert', owner: on(home), parentId: 'n_shore', slot: 'content', newNodeId: 'n_golink', primitive: 'button' },
            {
              type: 'node.setContent',
              owner: on(home),
              nodeId: 'n_golink',
              field: 'link',
              value: { type: 'page', target: about, anchor: 'team' }
            }
          ]
        },
        { label: 'Team link' }
      )
    );
    await checkout(s, 'c_a');
    const r = await review(s, 'c_c');
    const before = { revision: s.revision, heads: heads(dir) };
    const shore = { pageId: home, sectionId: 'n_shore' };
    expect(await s.checkVariation(r.stamp, { sections: [shore] }, 'Shore')).toMatchObject({ ok: false });
    const refused = await s.adoptVariation(r.stamp, { sections: [shore] }, 'Shore');
    expect(refused.ok).toBe(false);
    expect(refused.message).toMatch(
      new RegExp(
        `link in the “${s.state.pages[home].title}” page would go to “#team” on the “${s.state.pages[about].title}” page, which would have no section with that ID\\. Pick the section with that ID as well, or leave out the change that takes it away\\.$`
      )
    );
    expect({ revision: s.revision, heads: heads(dir) }).toEqual(before);
    // With the section it goes to, the link has somewhere to go.
    const both = await s.adoptVariation(r.stamp, { sections: [shore, { pageId: about, sectionId: 'n_team' }] }, 'Shore');
    expect(both).toMatchObject({ ok: true });
    expect(s.state.pages[about].rootIds).toContain('n_team');
  });
});

describe('choosing changes made since two branches started (#5437)', () => {
  /** Conversation `id`'s design changed on the canvas, with it open. */
  async function edit(s: ProjectSession, id: string, operations: EditOperation[]) {
    await checkout(s, id);
    await ok(s.apply({ operations }, { label: 'Edit' }));
  }

  it('says which branch made each change, so a sibling’s old colour is never taken as its own', async () => {
    const { dir, s, home } = await variations();
    // Since c_b branched, c_a (open in the chat) changed the background, and the accent c_b changed too.
    await edit(s, 'c_a', [
      { type: 'token.set', tokenId: 'color.background', value: '#fdf6e3' },
      { type: 'token.set', tokenId: 'color.accent', value: '#5b2a86' },
      {
        type: 'node.insert',
        owner: { kind: 'page', id: home },
        parentId: null,
        index: 0,
        newNodeId: 'n_here',
        componentId: 'layout.section'
      }
    ]);
    expect(commonBase(JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')), 'c_b', 'c_a')).toBe(
      heads(dir).c_b.base
    );
    const r = await review(s, 'c_b');
    // The two-way list holds all three, the background among them, as before.
    expect(r.diff.tokens.color.map((t) => t.id).sort()).toEqual(['color.accent', 'color.background', 'color.brand']);
    expect(r.sides?.tokens).toEqual({ 'color.brand': 'source', 'color.accent': 'both', 'color.background': 'destination' });
    expect(r.sides?.pages[home]).toEqual({ side: 'destination', sections: { n_here: 'destination' } });
    // The section c_c added is its own; the one c_a added since is c_a's, and the page changed on both.
    const c = await review(s, 'c_c');
    expect(c.sides?.pages[home]).toEqual({ side: 'both', sections: { n_shore: 'source', n_here: 'destination' } });
    // Taking c_b's own change leaves c_a's background and accent as c_a has them.
    expect(await s.adoptVariation(r.stamp, { tokens: ['color.brand'] }, 'Bold')).toMatchObject({ ok: true });
    expect(s.state.tokens.overrides['color.background']).toBe('#fdf6e3');
    expect(s.state.tokens.overrides['color.accent']).toBe('#5b2a86');
  });

  it('compares from where either was forked from the other, or both from one parent at once, and directly otherwise', async () => {
    const { dir, s } = await variations();
    await edit(s, 'c_a', [{ type: 'token.set', tokenId: 'color.background', value: '#fdf6e3' }]);
    // Into c_b, forked from c_a: what c_a changed since is c_a's (the variation's), what c_b changed is c_b's.
    await checkout(s, 'c_b');
    const up = await s.reviewVariation('c_a', 'c_b');
    if (!up.ok) throw new Error(up.message);
    expect(up.sides?.tokens).toEqual({ 'color.brand': 'destination', 'color.accent': 'destination', 'color.background': 'source' });
    // Into c_b from c_c, forked from c_a at the same design: c_c's section is its own, c_b's colours c_b's.
    const sib = await s.reviewVariation('c_c', 'c_b');
    if (!sib.ok) throw new Error(sib.message);
    expect(sib.sides?.tokens).toEqual({ 'color.brand': 'destination', 'color.accent': 'destination' });
    expect(Object.values(sib.sides!.pages).map((p) => p.side)).toEqual(['source']);
    // A sibling forked from c_a after c_a changed started from another design than c_b: compared as they are now.
    await checkout(s, 'c_a');
    chatFile(dir, 'c_e');
    const late = await s.forkStart('c_a');
    await s.forkRecord(late, 'c_a', 'c_e', null, null);
    expect(heads(dir).c_e.base).not.toBe(heads(dir).c_b.base);
    await checkout(s, 'c_b');
    const apart = await s.reviewVariation('c_e', 'c_b');
    if (!apart.ok) throw new Error(apart.message);
    expect(apart.sides).toBeUndefined();
    // A fork of a fork of c_a, each forked before the one it came from changed anything, compared with c_a: from where
    // the first was forked, so what the last changed is its own and what c_a changed since c_a's.
    const history = () => JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8'));
    await checkout(s, 'c_a');
    chatFile(dir, 'c_g');
    await s.forkRecord(await s.forkStart('c_a'), 'c_a', 'c_g', null, null);
    chatFile(dir, 'c_f');
    await s.forkRecord(await s.forkStart('c_g'), 'c_g', 'c_f', null, null);
    expect(commonBase(history(), 'c_f', 'c_a')).toBe(heads(dir).c_g.base);
    expect(commonBase(history(), 'c_a', 'c_f')).toBe(heads(dir).c_g.base);
    await edit(s, 'c_f', [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }]);
    await edit(s, 'c_a', [{ type: 'token.set', tokenId: 'color.text', value: '#222222' }]);
    await checkout(s, 'c_a');
    const down = await review(s, 'c_f');
    expect(down.sides?.tokens).toEqual({ 'color.brand': 'source', 'color.text': 'destination' });
    // One forked at c_b's head after c_b changed its colours started from a design that descends from c_b's base: compared
    // with c_a from there, c_b's colours coming with it as its own, and still so once c_b has moved on.
    chatFile(dir, 'c_h');
    await s.forkRecord(await s.forkStart('c_b'), 'c_b', 'c_h', null, null);
    expect(heads(dir).c_h).toMatchObject({ parent: 'c_b', fromHead: true });
    expect(commonBase(history(), 'c_h', 'c_a')).toBe(heads(dir).c_b.base);
    expect(commonBase(history(), 'c_h', 'c_b')).toBe(heads(dir).c_h.base);
    await edit(s, 'c_b', [{ type: 'token.set', tokenId: 'color.text', value: '#333333' }]);
    expect(commonBase(history(), 'c_h', 'c_a')).toBe(heads(dir).c_b.base);
    // An export while c_b is open records what was published, not a change to its design: a fork after it is c_b's still.
    await checkout(s, 'c_b');
    expect(await s.recordPublished(s.state)).toBeNull();
    chatFile(dir, 'c_p');
    await s.forkRecord(await s.forkStart('c_b'), 'c_b', 'c_p', null, null);
    expect(heads(dir).c_p).toMatchObject({ base: heads(dir).c_b.head, parent: 'c_b', fromHead: true });
    // Another fork of that design after it starts from the same state, so the two share it.
    chatFile(dir, 'c_p2');
    await s.forkRecord(await s.forkStart('c_b'), 'c_b', 'c_p2', null, null);
    expect(heads(dir).c_p2.base).toBe(heads(dir).c_p.base);
    expect(commonBase(history(), 'c_p', 'c_p2')).toBe(heads(dir).c_p.base);
    expect(commonBase(history(), 'c_p', 'c_a')).toBe(heads(dir).c_b.base);
    // A design direction from c_b's latest reply starts at its head; a second from that reply after c_b changed again
    // starts where the first did, and so from c_b's head as it was then.
    chatFile(dir, 'c_d1');
    await s.forkRecord(await s.directionSeed('c_b', { latest: true }), 'c_b', 'c_d1', null, null);
    expect(heads(dir).c_d1).toMatchObject({ parent: 'c_b', fromHead: true });
    await edit(s, 'c_b', [{ type: 'token.set', tokenId: 'color.text', value: '#444444' }]);
    chatFile(dir, 'c_d2');
    await s.forkRecord(await s.directionSeed('c_b', { latest: true, sibling: 'c_d1' }), 'c_b', 'c_d2', null, null);
    expect(heads(dir).c_d2).toMatchObject({ base: heads(dir).c_d1.base, parent: 'c_b', fromHead: true });
    expect(commonBase(history(), 'c_d2', 'c_d1')).toBe(heads(dir).c_d1.base);
    await checkout(s, 'c_b');
    // Variations tried from c_b's latest reply start at its head too.
    chatFile(dir, 'c_v');
    const seed = await s.variationSeed('c_b', 'run_try');
    await s.forkRecord(seed, 'c_b', 'c_v', { runId: 'run_try' }, null);
    expect(heads(dir).c_v).toMatchObject({ parent: 'c_b', fromHead: true });
    expect(commonBase(history(), 'c_v', 'c_a')).toBe(heads(dir).c_b.base);
    await checkout(s, 'c_a');
    const fromEdited = await review(s, 'c_h');
    expect(fromEdited.sides?.tokens).toMatchObject({
      'color.brand': 'source',
      'color.accent': 'source',
      'color.background': 'destination'
    });
    await checkout(s, 'c_b');
    // A conversation never forked from either shares no starting design with them: compared as they are now.
    chatFile(dir, 'c_d');
    await s.ownBranch('c_d');
    await ok(s.apply({ operations: [{ type: 'token.set', tokenId: 'color.text', value: '#111111' }] }, { label: 'Ink' }));
    await checkout(s, 'c_a');
    const direct = await review(s, 'c_d');
    expect(direct.diff.tokens.color.length).toBeGreaterThan(0);
    expect(direct.sides).toBeUndefined();
  });

  it('compares a fork of a fork through it only from a design that fork had made its own', () => {
    // c_c forked from c_b at a reply c_b inherited from c_a, older than c_b's base: no base claimed with c_a.
    const h = (c: object): HistoryFile =>
      ({
        branches: { c_a: { base: null, head: 'r_a' }, c_b: { base: 'r_1', head: 'r_2', parent: 'c_a' }, c_c: c as BranchState }
      }) as unknown as HistoryFile;
    expect(commonBase(h({ base: 'r_0', head: 'r_3', parent: 'c_b' }), 'c_c', 'c_a')).toBeNull();
    expect(commonBase(h({ base: 'r_0', head: 'r_3', parent: 'c_b' }), 'c_a', 'c_c')).toBeNull();
    // Forked at c_b's head, or at c_b's base before c_b changed anything: from where c_b was forked.
    expect(commonBase(h({ base: 'r_2', head: 'r_3', parent: 'c_b', fromHead: true }), 'c_c', 'c_a')).toBe('r_1');
    expect(commonBase(h({ base: 'r_1', head: 'r_3', parent: 'c_b' }), 'c_c', 'c_a')).toBe('r_1');
    // With c_b, from where c_c was forked, whichever.
    expect(commonBase(h({ base: 'r_0', head: 'r_3', parent: 'c_b' }), 'c_c', 'c_b')).toBe('r_0');
    // Down a longer chain, and across two lines from one conversation at the same design (and not at another).
    const long = {
      branches: {
        c_a: { base: null, head: 'r_a' },
        c_b: { base: 'r_1', head: 'r_2', parent: 'c_a' },
        c_c: { base: 'r_2', head: 'r_4', parent: 'c_b', fromHead: true },
        c_d: { base: 'r_4', head: 'r_5', parent: 'c_c', fromHead: true },
        c_e: { base: 'r_1', head: 'r_6', parent: 'c_a' },
        c_f: { base: 'r_7', head: 'r_8', parent: 'c_a' }
      }
    } as unknown as HistoryFile;
    expect(commonBase(long, 'c_d', 'c_a')).toBe('r_1');
    expect(commonBase(long, 'c_d', 'c_b')).toBe('r_2');
    expect(commonBase(long, 'c_d', 'c_e')).toBe('r_1');
    expect(commonBase(long, 'c_e', 'c_d')).toBe('r_1');
    expect(commonBase(long, 'c_d', 'c_f')).toBeNull();
    // Two forks of c_b at different designs of it share no base, though both descend from c_a's at c_b's fork.
    const apart = {
      branches: {
        c_a: { base: null, head: 'r_a' },
        c_b: { base: 'r_1', head: 'r_9', parent: 'c_a' },
        c_c: { base: 'r_2', head: 'r_3', parent: 'c_b', fromHead: true },
        c_d: { base: 'r_4', head: 'r_5', parent: 'c_b', fromHead: true }
      }
    } as unknown as HistoryFile;
    expect(commonBase(apart, 'c_c', 'c_d')).toBeNull();
    // So too one generation down.
    const below = {
      branches: {
        ...apart.branches,
        c_e: { base: 'r_3', head: 'r_6', parent: 'c_c', fromHead: true },
        c_f: { base: 'r_5', head: 'r_7', parent: 'c_d', fromHead: true }
      }
    } as unknown as HistoryFile;
    expect(commonBase(below, 'c_e', 'c_f')).toBeNull();
    expect(commonBase(below, 'c_e', 'c_b')).toBe('r_2');
    // Kept as read back only with a parent, and only as true.
    const ref = (c: string) => c.repeat(64);
    const read = usableDesignStates({
      branches: {
        c_a: { base: null, head: ref('a') },
        c_b: { base: ref('b'), head: ref('b'), parent: 'c_a', fromHead: true },
        c_c: { base: ref('c'), head: ref('c'), fromHead: true },
        c_d: { base: ref('d'), head: ref('d'), parent: 'c_a', fromHead: 'yes' }
      }
    } as unknown as HistoryFile).branches!;
    expect(read.c_b).toEqual({ base: ref('b'), head: ref('b'), parent: 'c_a', fromHead: true });
    expect(read.c_c).toEqual({ base: ref('c'), head: ref('c') });
    expect(read.c_d).toEqual({ base: ref('d'), head: ref('d'), parent: 'c_a' });
  });

  it('compares directly when the design both started from can’t be read', async () => {
    const { dir, s } = await variations();
    await edit(s, 'c_a', [{ type: 'token.set', tokenId: 'color.background', value: '#fdf6e3' }]);
    const base = heads(dir).c_b.base!;
    // The base's own styles document (each branch has changed its styles since) is gone from History's store.
    const blobs = join(dir, '.siteorigin', 'history', 'blobs');
    const manifest = JSON.parse(readFileSync(join(blobs, `${base}.json`), 'utf8')) as { docs: Record<string, string> };
    const tokens = manifest.docs['siteorigin/tokens.json'];
    for (const id of ['c_a', 'c_b'])
      expect(
        (JSON.parse(readFileSync(join(blobs, `${heads(dir)[id].head}.json`), 'utf8')) as typeof manifest).docs['siteorigin/tokens.json']
      ).not.toBe(tokens);
    rmSync(join(blobs, `${tokens}.json`));
    const r = await review(s, 'c_b');
    expect(r.sides).toBeUndefined();
    expect(r.diff.tokens.color.map((t) => t.id).sort()).toEqual(['color.accent', 'color.background', 'color.brand']);
  });

  it('refuses a pick that would bring a style changed here since over that change, unless it is ticked too', async () => {
    const { s } = await variations();
    // c_b's accent follows its surface colour, which c_b left as it was; c_a changed the surface since.
    await edit(s, 'c_b', [{ type: 'token.set', tokenId: 'color.accent', value: { token: 'color.surface' } }]);
    await edit(s, 'c_a', [{ type: 'token.set', tokenId: 'color.surface', value: '#ffeeee' }]);
    const r = await review(s, 'c_b');
    expect(r.sides?.tokens['color.surface']).toBe('destination');
    const before = s.revision;
    const refused = await s.checkVariation(r.stamp, { tokens: ['color.accent'] }, 'Bold');
    expect(refused.ok).toBe(false);
    expect(refused.message).toMatch(
      /^What was picked needs the “[^”]+” style as “Bold” has it, which would undo a change made to it here since the two branched\. Tick “[^”]+” as well to take it anyway, or leave out what needs it\.$/
    );
    expect(await s.adoptVariation(r.stamp, { tokens: ['color.accent'] }, 'Bold')).toMatchObject({ ok: false });
    expect(s.revision).toBe(before);
    expect(s.state.tokens.overrides['color.surface']).toBe('#ffeeee');
    // Ticked as well, it is the author's choice.
    expect(await s.adoptVariation(r.stamp, { tokens: ['color.accent', 'color.surface'] }, 'Bold')).toMatchObject({ ok: true });
    expect(s.state.tokens.overrides['color.accent']).toEqual({ token: 'color.surface' });
  });

  it('marks a style of the variation’s own as changed here too when picking it would bring one changed here', async () => {
    const { dir, s } = await variations();
    // Both start with a dark palette whose accent mixes in the brand colour by its CSS variable; c_a changes the dark
    // brand, c_x the light accent. Picking the accent brings the brand along, so a kind ticked whole leaves it out.
    await edit(s, 'c_a', [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.accent', scheme: 'dark', value: 'color-mix(in srgb, var(--so-color-brand) 50%, white)' }
    ]);
    await checkout(s, 'c_a');
    chatFile(dir, 'c_x');
    await s.forkRecord(await s.forkStart('c_a'), 'c_a', 'c_x', null, null);
    await edit(s, 'c_x', [
      { type: 'token.set', tokenId: 'color.accent', value: '#e07a1f' },
      { type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#556677' }
    ]);
    // The brand it brings, changed only in c_x, undoes nothing here: the accent is c_x's own.
    await checkout(s, 'c_a');
    expect((await review(s, 'c_x')).sides?.tokens['color.accent']).toBe('source');
    await edit(s, 'c_a', [{ type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#334455' }]);
    const r = await review(s, 'c_x');
    expect(r.sides?.tokens['color.accent']).toBe('both');
    expect((await s.checkVariation(r.stamp, { tokens: ['color.accent'] }, 'Bold')).ok).toBe(false);
  });

  it('never asks for the palettes when they wouldn’t settle what a pick would undo', async () => {
    const { dir, s } = await variations();
    // Both start with a dark palette and a colour of the site's own; c_x's accent follows it; c_a renamed it, then
    // turned its dark palette off.
    await edit(s, 'c_a', [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.create', group: 'color', label: 'Mist', value: '#ccddee' }
    ]);
    const mist = s.state.tokens.custom.find((t) => t.label === 'Mist')!.id;
    await checkout(s, 'c_a');
    chatFile(dir, 'c_x');
    await s.forkRecord(await s.forkStart('c_a'), 'c_a', 'c_x', null, null);
    await edit(s, 'c_x', [{ type: 'token.set', tokenId: 'color.accent', value: { token: mist } }]);
    await edit(s, 'c_a', [
      { type: 'token.rename', tokenId: mist, label: 'Fog' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    const r = await review(s, 'c_x');
    for (const pick of [{ tokens: ['color.accent'] }, { tokens: ['color.accent'], colorScheme: true }]) {
      const refused = await s.checkVariation(r.stamp, pick, 'Bold');
      expect(refused.ok).toBe(false);
      expect(refused.message).toMatch(/would undo a change made to it here since the two branched\./);
      expect(refused.message).not.toContain('Palettes');
    }
  });

  it('asks for the palettes to pick a style whose dark colour, changed here, comes with them', async () => {
    const { dir, s } = await variations();
    // Both start with a dark palette; c_x's accent follows its surface; c_a gave the surface another dark colour, then
    // turned its dark palette off. Its dark colours come with the palettes then, so the surface has no row.
    await edit(s, 'c_a', [{ type: 'token.setColorScheme', mode: 'system' }]);
    await checkout(s, 'c_a');
    chatFile(dir, 'c_x');
    await s.forkRecord(await s.forkStart('c_a'), 'c_a', 'c_x', null, null);
    await edit(s, 'c_x', [{ type: 'token.set', tokenId: 'color.accent', value: { token: 'color.surface' } }]);
    await edit(s, 'c_a', [
      { type: 'token.set', tokenId: 'color.surface', scheme: 'dark', value: '#101820' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    const r = await review(s, 'c_x');
    expect(listedStyleChanges(r.diff, 'color.surface')).toEqual([]);
    const refused = await s.checkVariation(r.stamp, { tokens: ['color.accent'] }, 'Bold');
    expect(refused.ok).toBe(false);
    expect(refused.message).toMatch(
      /needs the “[^”]+” style as “Bold” has it, .* Tick “Palettes” as well to take “Bold”’s dark colours, “[^”]+”’s among them, or leave out what needs it\.$/
    );
    // With the palettes ticked, their dark colours are the choice made.
    expect(await s.adoptVariation(r.stamp, { tokens: ['color.accent'], colorScheme: true }, 'Bold')).toMatchObject({ ok: true });
    expect(s.state.tokens.darkOverrides?.['color.surface']).not.toBe('#101820');
  });
});

describe('promoting a variation to the conversation its family started from (#5435)', () => {
  it('opens that conversation with its own design, then applies the branch’s whole design to it as a step Undo takes back alone', async () => {
    const { dir, s } = await variations();
    // The author opened Bold to refine it: its design is on the canvas.
    await checkout(s, 'c_b');
    expect(s.state.tokens.overrides['color.brand']).toBe('#0b3d2e');
    const { c_a: root, c_b: bold } = heads(dir);
    const before = s.historyInfo().entries.length;
    // Promoting it opens c_a, where the family started, its own design put back on the site as a step of its own.
    expect(await s.checkoutBranch('c_a', { title: 'c_a', running: null })).toMatchObject({ status: 'applied' });
    expect(s.state.tokens.overrides['color.brand']).not.toBe('#0b3d2e');
    // Then Bold's whole design is applied to c_a.
    const r = await s.adoptVariation((await review(s, 'c_b')).stamp, { whole: true }, 'Bold');
    expect(r).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(s.state.tokens.overrides['color.brand']).toBe('#0b3d2e');
    // Two steps and no more: the switch, and the apply.
    expect(
      s
        .historyInfo()
        .entries.slice(before)
        .map((e) => e.label)
    ).toEqual(['Switch to “c_a”', 'Apply “Bold” design']);
    // c_a's branch has Bold's design now, and Bold's own is where it was.
    expect(heads(dir).c_b).toEqual(bold);
    expect(heads(dir).c_a.head).not.toBe(root.head);
    // The notice's Undo takes back the apply alone: c_a keeps the site, with the design it had.
    await ok(s.undoEntry(r.entryId!));
    expect(s.state.tokens.overrides['color.brand']).not.toBe('#0b3d2e');
    expect(heads(dir).c_a.head).toBe(root.head);
    expect(heads(dir).c_b).toEqual(bold);
    expect((await review(s, 'c_b')).stamp.into).toBe('c_a');
  });
});

describe('what a variation applied must not leave broken (#5177)', () => {
  it('finds a link of the header that would go nowhere on one more page than it does now', () => {
    const s = structuredClone(createStarterState('business', 'Coast', false));
    const home = s.site.homePageId;
    const first = s.pages[home].rootIds[0];
    (s.pages[home].nodes[first] as { anchor?: string }).anchor = 'team';
    const header = s.site.shell.header;
    const nav = header.nodes[header.rootIds[0]] as unknown as { props: { links: Array<{ link: unknown }> } };
    nav.props.links[0].link = { type: 'anchor', target: 'team' };
    // It goes nowhere on every page but Home already: nothing new.
    expect(sectionLinkBroken(s, structuredClone(s))).toBeNull();
    const next = structuredClone(s);
    delete (next.pages[home].nodes[first] as { anchor?: string }).anchor;
    expect(sectionLinkBroken(s, next)).toMatch(
      new RegExp(`link in the header would go to “#team” on the “${s.pages[home].title}” page, which would have no section with that ID\\.`)
    );
  });

  it('tells two links of one placement apart by where they are, whatever their words, one put right as the other breaks', () => {
    const s = structuredClone(createStarterState('business', 'Coast', false));
    const home = s.site.homePageId;
    (s.pages[home].nodes[s.pages[home].rootIds[0]] as { anchor?: string }).anchor = 'team';
    const navOf = (state: ProjectState) => {
      const header = state.site.shell.header;
      return (header.nodes[header.rootIds[0]] as unknown as { props: { links: Array<{ label?: unknown; link: unknown }> } }).props.links;
    };
    const links = navOf(s);
    expect(links.length).toBeGreaterThan(1);
    for (const item of links.slice(0, 2)) item.label = 'Team';
    links[0].link = { type: 'anchor', target: 'team' };
    links[1].link = { type: 'url', target: 'https://example.com/' };
    expect(sectionLinkBroken(s, structuredClone(s))).toBeNull();
    // The broken one put right, and the other, with the same words, broken the same way.
    const next = structuredClone(s);
    navOf(next)[0].link = { type: 'url', target: 'https://example.com/' };
    navOf(next)[1].link = { type: 'anchor', target: 'team' };
    expect(sectionLinkBroken(s, next)).toMatch(
      /link in the header would go to “#team” on the “.+” page, which would have no section with that ID\./
    );
  });

  it('finds a file a save would write anew where the project folder has one on its way under other capitals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-case-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'siteorigin/components/C_CARD'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin/components/C_CARD/notes.txt'), 'Old notes');
    mkdirSync(join(dir, 'siteorigin/pages'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin/pages/PG_HOME.json'), '{}');
    // Behind a path that is fine.
    expect(caseOnlyOnDisk(dir, ['siteorigin/pages/pg_new.json', 'siteorigin/components/c_card/component.json'])).toMatch(
      /^the site would save “siteorigin\/components\/c_card\/component\.json”, and the project folder has “siteorigin\/components\/C_CARD”/
    );
    // A file at the end of the path counts as a folder on its way does.
    expect(caseOnlyOnDisk(dir, ['siteorigin/pages/pg_home.json'])).toMatch(/has “siteorigin\/pages\/PG_HOME\.json”/);
    // As the disk folds names: a long s is an s.
    mkdirSync(join(dir, 'siteorigin/components/proj.ſtory-ab12c'));
    expect(caseOnlyOnDisk(dir, ['siteorigin/components/proj.story-ab12c/component.json'])).toMatch(
      /has “siteorigin\/components\/proj\.ſtory-ab12c”/
    );
    // A link on the way takes it to another folder.
    symlinkSync(join(dir, 'siteorigin/pages'), join(dir, 'siteorigin/components/proj.link-ab12c'), 'junction');
    expect(caseOnlyOnDisk(dir, ['siteorigin/components/proj.link-ab12c/component.json'])).toBe(
      'the site would save “siteorigin/components/proj.link-ab12c/component.json”, and “siteorigin/components/proj.link-ab12c” in the project folder is a link to somewhere else, where it would land instead. Remove the link first.'
    );
    // So does a link at the file itself (which Windows makes only for an administrator).
    if (process.platform !== 'win32') {
      symlinkSync(join(dir, 'siteorigin/pages/PG_HOME.json'), join(dir, 'siteorigin/pages/pg_linked.json'));
      expect(caseOnlyOnDisk(dir, ['siteorigin/pages/pg_linked.json'])).toMatch(
        /“siteorigin\/pages\/pg_linked\.json” in the project folder is a link/
      );
    }
    // Folders and files spelled as they are, or not there yet, are fine.
    expect(
      caseOnlyOnDisk(dir, [
        'siteorigin/components/C_CARD/component.json',
        'siteorigin/components/c_new/component.json',
        'siteorigin/pages/pg_new.json'
      ])
    ).toBeNull();
  });

  // Windows makes a link that goes round in a circle only for an administrator.
  it.skipIf(process.platform === 'win32')('takes a folder it can’t read as one that may hold any name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-case-'));
    dirs.push(dir);
    // A folder that can't be listed (a link to itself, which no one can read, whoever they are).
    const loop = join(dir, 'loop');
    symlinkSync(loop, loop);
    expect(caseOnlyOnDisk(loop, ['siteorigin/pages/pg_new.json'])).toBe(
      'the site would save “siteorigin/pages/pg_new.json”, and the project folder’s “.” can’t be read to make sure no file or folder there has its name in other capitals.'
    );
  });

  // Windows and whoever runs as root list a folder without the permission to.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'takes a folder on the way it may not list as one that may hold any name',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'so-case-'));
      dirs.push(dir);
      mkdirSync(join(dir, 'siteorigin/components'), { recursive: true });
      chmodSync(join(dir, 'siteorigin/components'), 0o311);
      try {
        expect(caseOnlyOnDisk(dir, ['siteorigin/components/proj.card-ab12c/component.json'])).toBe(
          'the site would save “siteorigin/components/proj.card-ab12c/component.json”, and the project folder’s “siteorigin/components” can’t be read to make sure no file or folder there has its name in other capitals.'
        );
        // Listed, but not to be gone into: the entry on the way can't be looked at, so it may be a link.
        mkdirSync(join(dir, 'siteorigin/pages/pg_inner'), { recursive: true });
        chmodSync(join(dir, 'siteorigin/pages'), 0o644);
        expect(caseOnlyOnDisk(dir, ['siteorigin/pages/pg_inner/x.json'])).toBe(
          'the site would save “siteorigin/pages/pg_inner/x.json”, and the project folder’s “siteorigin/pages/pg_inner” can’t be read to make sure it isn’t a link to somewhere else.'
        );
      } finally {
        chmodSync(join(dir, 'siteorigin/components'), 0o755);
        chmodSync(join(dir, 'siteorigin/pages'), 0o755);
      }
    }
  );

  it('finds a file a save would write or remove that differs from another only in capital letters', () => {
    const s = structuredClone(createStarterState('blank', 'Coast', false));
    const code = (id: string, name: string, sourcePath: string) =>
      ({ id, name, kind: 'code', owner: 'project', sourcePath, source: '<p>Hi</p>' }) as unknown as ProjectState['components'][string];
    s.components.c_badge = code('c_badge', 'Badge', 'src/lib/siteorigin/custom/Badge-c1.svelte');
    const next = structuredClone(s);
    expect(caseOnlyFile(s, next)).toBeNull();
    // Renamed but for its capitals.
    next.components.c_badge = { ...next.components.c_badge, sourcePath: 'src/lib/siteorigin/custom/badge-C1.svelte' };
    expect(caseOnlyFile(s, next)).toBe(
      'the “Badge” component keeps its code in “src/lib/siteorigin/custom/badge-C1.svelte”, which differs from “src/lib/siteorigin/custom/Badge-c1.svelte” only in capital letters. Rename one of them first.'
    );
    // Two new files of one name but for its capitals.
    const two = structuredClone(s);
    two.components.c_one = code('c_one', 'One', 'src/lib/siteorigin/custom/Pair.svelte');
    two.components.c_two = code('c_two', 'Two', 'src/lib/siteorigin/custom/PAIR.svelte');
    expect(caseOnlyFile(s, two)).toMatch(
      /^the “One” component keeps its code in “src\/lib\/siteorigin\/custom\/Pair\.svelte”, which differs from “src\/lib\/siteorigin\/custom\/PAIR\.svelte”/
    );
    // Two the site has already, as they are, written by nothing: not this change's to refuse, nor a change elsewhere.
    expect(caseOnlyFile(two, structuredClone(two))).toBeNull();
    const elsewhere = structuredClone(two);
    elsewhere.site.name = 'Elsewhere';
    expect(caseOnlyFile(two, elsewhere)).toBeNull();
    // But writing one of them again writes the other, and removing one removes the other's file with it.
    const rewritten = structuredClone(two);
    rewritten.components.c_one.source = '<p>Changed</p>';
    expect(caseOnlyFile(two, rewritten)).toMatch(/^the “One” component keeps its code in “src\/lib\/siteorigin\/custom\/Pair\.svelte”/);
    const removed = structuredClone(two);
    delete removed.components.c_two;
    expect(caseOnlyFile(two, removed)).toMatch(/^the “Two” component keeps its code in “src\/lib\/siteorigin\/custom\/PAIR\.svelte”/);
    // A page's document counts as much as a component's code.
    const home = Object.keys(s.pages)[0];
    const pages = structuredClone(s);
    pages.pages.pg_Upper = { ...structuredClone(s.pages[home]), id: 'pg_Upper', route: '/upper' };
    pages.pages.pg_upper = { ...structuredClone(s.pages[home]), id: 'pg_upper', route: '/lower' };
    expect(caseOnlyFile(s, pages)).toMatch(
      /^the site would save “siteorigin\/pages\/pg_Upper\.json”, which differs from “siteorigin\/pages\/pg_upper\.json” only in capital letters/
    );
  });
});
