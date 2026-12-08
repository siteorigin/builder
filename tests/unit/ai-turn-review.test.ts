/**
 * Reviewing an earlier AI turn in History and taking it back without guessing (issue 164): what the turn changed and
 * what came after it, named with their values; the turn undone on its own when every later change is separate from
 * it, as one step that can itself be undone; and refused, changing nothing, when a later change depends on it, which
 * leaves History's step back through both.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { headerMenu } from '@engine/tree';
import { runStanding } from '@shared/turns';
import type { InstanceNode } from '@shared/types';
import type { ChatMessage } from '@shared/api';
import type { LiveNote, NoteChange } from '@shared/live/notes';
import { ProjectSession } from '../../src/main/project/session';
import { reviewEntryId, reviewNote, standingNote, undoableId } from '../../src/renderer/src/lib/result';
import { reviewPlan, stepChangeText, turnName } from '../../src/renderer/src/lib/turn-review';
import { ownAddress, ownAddresses, sideChanges, stepChanges } from '../../src/main/project/turn-review';
import { withManaged } from './fixtures/component-contract-designs';
import { defFile } from '@shared/component-paths';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A session on the business starter; `managed` sections are the managed designs of their contracts (fixtures/component-contract-designs). */
async function make(...managed: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'so-turn-review-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, withManaged(createStarterState('business', 'Field Notes Bookshop', false), ...managed));
  open.push(s);
  return { dir, s };
}
async function reopen(dir: string) {
  const s = await ProjectSession.open(dir, 'test');
  open.push(s);
  return s;
}
async function ok(p: Promise<{ ok: boolean; error?: { message: string } }>) {
  const r = await p;
  expect(r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
  return r;
}

const PICKS = 'pg_staffpicks';
/** The AI adds a Staff picks page with a link to it in the header: one History step carrying its run. */
async function addStaffPicks(s: ProjectSession, runId = 'run_picks') {
  expect(await s.beginRun(runId)).toBeNull();
  await ok(
    s.apply(
      {
        operations: [
          { type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/', layoutId: 'intro', addToNavigation: true }
        ]
      },
      { label: 'AI', source: 'ai', runId, history: false }
    )
  );
  expect(await s.completeRun('AI: Add a Staff picks page')).toBe(true);
  const entry = s.historyInfo().entries.find((e) => e.runId === runId)!;
  expect(menuTargets(s)).toContain(PICKS);
  return entry.id;
}
const homeId = (s: ProjectSession) => s.state.site.homePageId;
const menuTargets = (s: ProjectSession) =>
  ((headerMenu(s.state)?.node.props.links ?? []) as Array<{ link: { target: string } }>).map((l) => l.link.target);
const setHomeTitle = (s: ProjectSession, seoTitle: string) =>
  ok(s.apply({ operations: [{ type: 'page.update', pageId: homeId(s), seoTitle }] }, { label: 'Change browser title (Home)' }));
/** The Home hero's main button, which takes a link. */
const hero = (s: ProjectSession) =>
  s.state.pages[homeId(s)].rootIds.find(
    (id) => s.state.components[(s.state.pages[homeId(s)].nodes[id] as InstanceNode).definitionId]?.componentId === 'hero.split'
  )!;
const linkHero = (s: ProjectSession, value: unknown) =>
  ok(
    s.apply(
      { operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: homeId(s) }, nodeId: hero(s), prop: 'primaryLink', value }] },
      { label: 'Change button link' }
    )
  );
const standing = (s: ProjectSession, runId = 'run_picks') => runStanding(runId, s.historyInfo());
/** Everything a refused change must leave alone. */
const unchanged = (s: ProjectSession) => ({
  state: JSON.stringify(s.state),
  revision: s.revision,
  history: JSON.stringify(s.historyInfo())
});

describe('reviewing an earlier AI turn (issue 164)', () => {
  it('takes the turn back on its own and keeps a later, unrelated Browser title on Home', async () => {
    const { dir, s } = await make();
    const siteBefore = readFileSync(join(dir, 'siteorigin/site.json'), 'utf8');
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'November client proof');
    // The turn is no longer the newest step, so the card's Undo turn is refused, and a step back in History takes the
    // title with it.
    expect((await s.undoGroup('run_picks')).ok).toBe(false);

    const before = unchanged(s);
    const { review } = await s.reviewAiEntry(entryId);
    // A review never writes.
    expect(unchanged(s)).toEqual(before);
    expect(review).toMatchObject({
      entryId,
      runId: 'run_picks',
      label: 'AI: Add a Staff picks page',
      revision: s.revision,
      applied: true,
      redoable: 0,
      revert: { ok: true }
    });
    expect(review!.changes).toEqual(
      expect.arrayContaining([
        { owner: 'Staff picks', property: 'Page', change: 'added', after: '/staff-picks/' },
        { owner: 'Header', property: 'Link', change: 'added', after: 'Staff picks' }
      ])
    );
    expect(review!.later).toHaveLength(1);
    expect(review!.later[0]).toMatchObject({ label: 'Change browser title (Home)', source: 'user', relation: 'separate' });
    expect(review!.later[0].changes).toEqual([
      { owner: 'Home', property: 'Browser title', change: 'added', after: 'November client proof' }
    ]);

    const r = await ok(s.revertAiEntry(entryId, { revision: review!.revision, history: review!.history }));
    expect(s.state.pages[PICKS]).toBeUndefined();
    expect(menuTargets(s)).not.toContain(PICKS);
    expect(s.state.pages[homeId(s)].seo.title).toBe('November client proof');
    // The site settings and header are exactly as they were before the turn.
    expect(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).toBe(siteBefore);
    // One new step, which reads the turn as undone, and the turn's own step stays where it was.
    const steps = s.historyInfo().entries;
    expect(steps.map((e) => e.label)).toEqual([
      ...JSON.parse(before.history).entries.map((e: { label: string }) => e.label),
      'Undo AI turn: Add a Staff picks page'
    ]);
    expect(steps.at(-1)).toMatchObject({
      id: (r as { entryId?: string }).entryId,
      source: 'user',
      revertsRunId: 'run_picks',
      applied: true
    });
    expect(steps.find((e) => e.id === entryId)?.applied).toBe(true);
    expect(standing(s)).toBe('undone');
    const again = await s.reviewAiEntry(entryId);
    expect(again.review?.revertedBy?.label).toBe('Undo AI turn: Add a Staff picks page');
    expect(again.review?.revert).toEqual({
      ok: false,
      reason: 'It was already undone on its own by “Undo AI turn: Add a Staff picks page”. Undo that change to bring the turn back.'
    });

    // Undoing that step brings the turn back, title kept; redoing takes it away again.
    await ok(s.undo());
    expect(s.state.pages[PICKS]?.title).toBe('Staff picks');
    expect(menuTargets(s)).toContain(PICKS);
    expect(s.state.pages[homeId(s)].seo.title).toBe('November client proof');
    expect(standing(s)).toBe('applied');
    await ok(s.redo());
    expect(s.state.pages[PICKS]).toBeUndefined();
    expect(standing(s)).toBe('undone');

    await s.close();
    const s2 = await reopen(dir);
    expect(s2.state.pages[PICKS]).toBeUndefined();
    expect(s2.state.pages[s2.state.site.homePageId].seo.title).toBe('November client proof');
    expect(standing(s2)).toBe('undone');
  });

  it('names a later change to the page the turn added, refuses to take the turn back alone, and leaves the step back through both', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await ok(
      s.apply(
        { operations: [{ type: 'page.update', pageId: PICKS, seoTitle: 'Our favourite books' }] },
        { label: 'Change browser title (Staff picks)' }
      )
    );
    const laterId = s.historyInfo().entries.at(-1)!.id;

    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later).toHaveLength(1);
    expect(review!.later[0]).toMatchObject({
      entryId: laterId,
      relation: 'depends',
      reason: 'It changes Staff picks, which this turn added.'
    });
    expect(review!.later[0].changes).toEqual([
      { owner: 'Staff picks', property: 'Browser title', change: 'added', after: 'Our favourite books' }
    ]);
    expect(review!.revert).toEqual({
      ok: false,
      reason: 'A later change depends on it, so it can only be undone together with that change.'
    });

    // Asked for anyway, it changes nothing.
    const before = unchanged(s);
    expect(await s.revertAiEntry(entryId, { revision: review!.revision })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: review!.revert.ok ? '' : review!.revert.reason }
    });
    expect(unchanged(s)).toEqual(before);

    // The safe way back is History's step through both, which keeps both redoable.
    await ok(s.stepTo(entryId, 'undo', { revision: s.revision, count: 2 }));
    expect(s.state.pages[PICKS]).toBeUndefined();
    expect(menuTargets(s)).not.toContain(PICKS);
    expect(standing(s)).toBe('undone');
    await ok(s.stepTo(laterId, 'redo', { revision: s.revision, count: 2 }));
    expect(s.state.pages[PICKS]?.seo.title).toBe('Our favourite books');
    expect(menuTargets(s)).toContain(PICKS);
  });

  it('refuses when a later change elsewhere links to the page the turn added, and says so', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await linkHero(s, { type: 'page', target: PICKS });
    const { review } = await s.reviewAiEntry(entryId);
    // On documents of its own, but it relies on the turn: it goes back with it.
    expect(review!.later[0]).toMatchObject({ relation: 'depends', reason: 'It adds a link to “Staff picks”, which this turn added.' });
    expect(review!.revert).toEqual({
      ok: false,
      reason: 'A later change depends on it, so it can only be undone together with that change.'
    });
    const before = unchanged(s);
    expect((await s.revertAiEntry(entryId, { revision: s.revision })).ok).toBe(false);
    expect(unchanged(s)).toEqual(before);
  });

  it('refuses when a later change links to the page by the site’s own web address', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'site.update', baseUrl: 'https://books.example' }] }, { label: 'Set website address' }));
    const entryId = await addStaffPicks(s);
    // A full address names no page, so no check notices when the page goes.
    await linkHero(s, { type: 'url', target: 'https://books.example/staff-picks/' });
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later[0]).toMatchObject({ relation: 'depends', reason: 'It adds a link to “Staff picks”, which this turn added.' });
    expect(review!.revert.ok).toBe(false);
    expect((await s.revertAiEntry(entryId, { revision: s.revision })).ok).toBe(false);
    expect(s.state.pages[PICKS]).toBeDefined();

    // A link to another of the site's pages by its address, or to that address on another site, is separate.
    for (const target of ['https://books.example/about/', 'https://elsewhere.example/staff-picks/']) {
      await ok(s.undo());
      await linkHero(s, { type: 'url', target });
      const separate = await s.reviewAiEntry(entryId);
      expect(separate.review?.later.map((l) => l.relation)).toEqual(['separate']);
      expect(separate.review?.revert).toEqual({ ok: true });
    }
  });

  it('refuses when a link typed before the turn would lead nowhere again', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'site.update', baseUrl: 'https://books.example' }] }, { label: 'Set website address' }));
    // Typed before the page existed, it works only while the turn's page is there.
    await linkHero(s, { type: 'url', target: 'https://books.example/staff-picks/' });
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'Kept');
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(review!.revert).toEqual({
      ok: false,
      reason: expect.stringMatching(
        /^Undoing it on its own would leave a problem: .* links to https:\/\/books\.example\/staff-picks\/, which would no longer be there\.$/
      )
    });
  });

  it('reads a typed address the way the site serves it', () => {
    const shop = [new URL('https://books.example/shop')];
    expect(ownAddress('https://BOOKS.example/shop/%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B/?ref=home', shop)).toBe(
      '/お問い合わせ/'
    );
    expect(ownAddress('https://books.example/shop/staff-picks/index.html#top', shop)).toBe('/staff-picks/');
    expect(ownAddress('https://books.example/shop', shop)).toBe('/');
    expect(ownAddress('https://books.example/other/staff-picks/', shop)).toBeNull();
    expect(ownAddress('http://books.example/shop/staff-picks/', shop)).toBeNull();
    expect(ownAddress('not a url', shop)).toBeNull();
    // Read on every public URL the site has had, not only the first that fits.
    expect(ownAddresses('https://books.example/shop/staff-picks/', [new URL('https://books.example'), ...shop])).toEqual([
      '/shop/staff-picks/',
      '/staff-picks/'
    ]);
  });

  it('tells a later separate change on the same page from one there that links to the turn’s page', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'Kept');
    await linkHero(s, { type: 'page', target: PICKS });
    await setHomeTitle(s, 'Kept again');
    const { review } = await s.reviewAiEntry(entryId);
    // The later title change keeps the link without adding it.
    expect(review!.later.map((l) => [l.label, l.relation])).toEqual([
      ['Change browser title (Home)', 'separate'],
      ['Change button link', 'depends'],
      ['Change browser title (Home)', 'separate']
    ]);
  });

  it('no longer counts a link to the turn’s page once a later change has taken it out again', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await linkHero(s, { type: 'page', target: PICKS });
    await linkHero(s, { type: 'page', target: s.state.site.pageOrder[1] });
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate', 'separate']);
    expect(review!.revert).toEqual({ ok: true });
    await ok(s.revertAiEntry(entryId, { revision: review!.revision, history: review!.history }));
    expect(s.state.pages[PICKS]).toBeUndefined();
  });

  it('treats a later link typed to a page the turn published, on a public URL it set, as depending on it', async () => {
    const { s } = await make();
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/' }] }, { label: 'Add page' })
    );
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: PICKS, draft: true }] }, { label: 'Make draft' }));
    expect(await s.beginRun('run_launch')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'site.update', baseUrl: 'https://books.example' },
            { type: 'page.update', pageId: PICKS, draft: false }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_launch', history: false }
      )
    );
    expect(await s.completeRun('AI: Launch Staff picks')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await linkHero(s, { type: 'url', target: 'https://books.example/staff-picks/' });
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later[0]).toMatchObject({ relation: 'depends', reason: 'It adds a link to “Staff picks”, which this turn published.' });
    expect(review!.revert.ok).toBe(false);
  });

  it('refuses when code the turn changed would come back importing a component deleted since', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'component.createCode', name: 'Badge', source: '<p>badge</p>\n' }] }, { label: 'Add Badge' }));
    const badge = Object.values(s.state.components).find((d) => d.name === 'Badge')!;
    const file = badge.sourcePath!.split('/').at(-1)!;
    await ok(
      s.apply(
        {
          operations: [
            { type: 'component.createCode', name: 'Card', source: `<script>\n\timport Badge from './${file}';\n</script>\n<Badge />\n` }
          ]
        },
        { label: 'Add Card' }
      )
    );
    const card = Object.values(s.state.components).find((d) => d.name === 'Card')!;
    expect(await s.beginRun('run_code')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.updateSource', definitionId: card.id, source: '<p>card</p>\n' }] },
        { label: 'AI', source: 'ai', runId: 'run_code', history: false }
      )
    );
    expect(await s.completeRun('AI: Simplify Card')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    // Card no longer needs Badge, so it can go.
    await ok(s.apply({ operations: [{ type: 'component.remove', definitionId: badge.id }] }, { label: 'Remove Badge' }));
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.changes).toEqual([{ owner: 'Card', property: 'Component code', change: 'changed' }]);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(review!.revert).toEqual({
      ok: false,
      reason: expect.stringMatching(/^Undoing it on its own would leave a problem: the code for “Card” would have problems: It imports/)
    });
  });

  it('refuses when taking back a page the turn published would leave a published page linking to a draft', async () => {
    const { s } = await make();
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/' }] }, { label: 'Add page' })
    );
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: PICKS, draft: true }] }, { label: 'Make draft' }));
    // Linked while it was a draft: publishing it is what let the website export go ahead.
    await linkHero(s, { type: 'page', target: PICKS });
    expect(await s.beginRun('run_publish')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'page.update', pageId: PICKS, draft: false }] },
        { label: 'AI', source: 'ai', runId: 'run_publish', history: false }
      )
    );
    expect(await s.completeRun('AI: Publish Staff picks')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await setHomeTitle(s, 'Kept');
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.changes).toEqual([{ owner: 'Staff picks', property: 'Draft', change: 'changed', before: 'Yes', after: 'No' }]);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(review!.revert).toEqual({
      ok: false,
      reason: expect.stringMatching(/^Undoing it on its own would leave a problem: a published page would link to a draft/)
    });
    // A link added after the turn to the page it published, beside the one Home already had, depends on it.
    await ok(
      s.apply(
        {
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: homeId(s) },
              nodeId: hero(s),
              prop: 'secondaryLink',
              value: { type: 'page', target: PICKS }
            }
          ]
        },
        { label: 'Change second link' }
      )
    );
    expect((await s.reviewAiEntry(entryId)).review!.later.at(-1)).toMatchObject({
      relation: 'depends',
      reason: 'It adds a link to “Staff picks”, which this turn published.'
    });
  });

  it('treats a later change to where a component is used as depending on a turn that changed its design', async () => {
    // A design drawn from data, whose defaults a turn changes in its manifest alone.
    const { s } = await make('hero.split');
    // The site's own copy of the hero, which the AI can redesign.
    await ok(
      s.apply(
        { operations: [{ type: 'component.fork', definitionId: (s.state.pages[homeId(s)].nodes[hero(s)] as InstanceNode).definitionId }] },
        { label: 'Fork hero' }
      )
    );
    const def = (s.state.pages[homeId(s)].nodes[hero(s)] as InstanceNode).definitionId;
    expect(s.state.components[def].owner).toBe('project');
    // Renamed only, the design shows the same: a later edit where it is used is separate.
    expect(await s.beginRun('run_rename')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.rename', definitionId: def, name: 'Shop hero' }] },
        { label: 'AI', source: 'ai', runId: 'run_rename', history: false }
      )
    );
    expect(await s.completeRun('AI: Rename the hero')).toBe(true);
    const renamed = s.historyInfo().entries.at(-1)!.id;
    await ok(
      s.apply(
        {
          operations: [
            { type: 'instance.setProp', owner: { kind: 'page', id: homeId(s) }, nodeId: hero(s), prop: 'heading', value: 'Read here' }
          ]
        },
        { label: 'Change heading' }
      )
    );
    expect((await s.reviewAiEntry(renamed)).review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(await s.beginRun('run_design')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.setPropDefault', definitionId: def, prop: 'lead', value: 'Books we love.' }] },
        { label: 'AI', source: 'ai', runId: 'run_design', history: false }
      )
    );
    expect(await s.completeRun('AI: Change the hero')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await setHomeTitle(s, 'Kept');
    await ok(
      s.apply(
        {
          operations: [
            { type: 'instance.setProp', owner: { kind: 'page', id: homeId(s) }, nodeId: hero(s), prop: 'heading', value: 'Read with us' }
          ]
        },
        { label: 'Change heading' }
      )
    );
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => [l.label, l.relation, l.reason])).toEqual([
      ['Change browser title (Home)', 'separate', undefined],
      ['Change heading', 'depends', 'It changes where “Shop hero” is used, after this turn changed its design.']
    ]);
    expect(review!.later[1].changes).toEqual([expect.objectContaining({ owner: 'Home', property: 'Heading', after: 'Read with us' })]);

    // A placement deleted since is no reason: the design it showed has nothing left to show there.
    await ok(s.undo());
    await ok(
      s.apply({ operations: [{ type: 'node.remove', owner: { kind: 'page', id: homeId(s) }, nodeId: hero(s) }] }, { label: 'Remove hero' })
    );
    const removed = await s.reviewAiEntry(entryId);
    expect(removed.review!.later.map((l) => l.relation)).toEqual(['separate', 'separate']);
    expect(removed.review!.revert).toEqual({ ok: true });
  });

  it('refuses when code the turn changed would come back importing a design deleted since, or rendering itself', async () => {
    const { s } = await make();
    // A design of the site's own, imported by Card's code.
    const section = s.state.pages[homeId(s)].rootIds[1];
    const made = await ok(
      s.apply(
        { operations: [{ type: 'component.createFromNode', owner: { kind: 'page', id: homeId(s) }, nodeId: section, name: 'Logos' }] },
        { label: 'Make component' }
      )
    );
    const logos = s.state.components[(made as { results?: Array<{ definitionId?: string }> }).results![0].definitionId!];
    await ok(
      s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Card',
              source: `<script>\n\timport Logos from '../generated/${defFile(logos).split('/').at(-1)}';\n</script>\n<Logos />\n`
            }
          ]
        },
        { label: 'Add Card' }
      )
    );
    const card = Object.values(s.state.components).find((d) => d.name === 'Card')!;
    expect(await s.beginRun('run_card')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.updateSource', definitionId: card.id, source: '<p>card</p>\n' }] },
        { label: 'AI', source: 'ai', runId: 'run_card', history: false }
      )
    );
    expect(await s.completeRun('AI: Simplify Card')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    const placed = s.state.pages[homeId(s)].rootIds.find(
      (id) => (s.state.pages[homeId(s)].nodes[id] as InstanceNode).definitionId === logos.id
    )!;
    await ok(
      s.apply({ operations: [{ type: 'node.remove', owner: { kind: 'page', id: homeId(s) }, nodeId: placed }] }, { label: 'Remove logos' })
    );
    await ok(s.apply({ operations: [{ type: 'component.remove', definitionId: logos.id }] }, { label: 'Delete Logos' }));
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate', 'separate']);
    expect(review!.revert).toEqual({
      ok: false,
      reason: expect.stringMatching(/^Undoing it on its own would leave a problem: the code for “Card” would have problems: It imports/)
    });

    // Code A rendered B until the turn took that out; B was then changed to render A.
    await ok(s.apply({ operations: [{ type: 'component.createCode', name: 'Bee', source: '<p>b</p>\n' }] }, { label: 'Add Bee' }));
    const bee = Object.values(s.state.components).find((d) => d.name === 'Bee')!;
    const file = (d: { sourcePath?: string }) => d.sourcePath!.split('/').at(-1)!;
    await ok(
      s.apply(
        {
          operations: [
            { type: 'component.createCode', name: 'Ay', source: `<script>\n\timport Bee from './${file(bee)}';\n</script>\n<Bee />\n` }
          ]
        },
        { label: 'Add Ay' }
      )
    );
    const ay = Object.values(s.state.components).find((d) => d.name === 'Ay')!;
    expect(await s.beginRun('run_ay')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.updateSource', definitionId: ay.id, source: '<p>a</p>\n' }] },
        { label: 'AI', source: 'ai', runId: 'run_ay', history: false }
      )
    );
    expect(await s.completeRun('AI: Simplify Ay')).toBe(true);
    const ayTurn = s.historyInfo().entries.at(-1)!.id;
    await ok(
      s.apply(
        {
          operations: [
            {
              type: 'component.updateSource',
              definitionId: bee.id,
              source: `<script>\n\timport Ay from './${file(ay)}';\n</script>\n<Ay />\n`
            }
          ]
        },
        { label: 'Change Bee' }
      )
    );
    const loop = await s.reviewAiEntry(ayTurn);
    expect(loop.review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(loop.review!.revert).toEqual({ ok: false, reason: expect.stringMatching(/would each render the next, without end\.$/) });
  });

  it('keeps a code import that asks for a file with a query', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'component.createCode', name: 'Badge', source: '<p>badge</p>\n' }] }, { label: 'Add Badge' }));
    const badge = Object.values(s.state.components).find((d) => d.name === 'Badge')!;
    await ok(
      s.apply(
        {
          operations: [
            {
              type: 'component.createCode',
              name: 'Card',
              source: `<script>\n\timport text from './${badge.sourcePath!.split('/').at(-1)}?raw';\n</script>\n<pre>{text}</pre>\n`
            }
          ]
        },
        { label: 'Add Card' }
      )
    );
    const card = Object.values(s.state.components).find((d) => d.name === 'Card')!;
    expect(await s.beginRun('run_raw')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.updateSource', definitionId: card.id, source: '<p>card</p>\n' }] },
        { label: 'AI', source: 'ai', runId: 'run_raw', history: false }
      )
    );
    expect(await s.completeRun('AI: Simplify Card')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await setHomeTitle(s, 'Kept');
    expect((await s.reviewAiEntry(entryId)).review!.revert).toEqual({ ok: true });
  });

  it('keeps a later link to an address an old address of the page still answers at once the turn is undone', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'site.update', baseUrl: 'https://books.example' }] }, { label: 'Set website address' }));
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/picks/' }] }, { label: 'Add page' })
    );
    expect(await s.recordPublished(s.state)).toBeNull();
    // Moved away once exported, its old address kept for it.
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: PICKS, route: '/staff-picks/' }] }, { label: 'Move page' }));
    expect(await s.beginRun('run_move')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'page.update', pageId: PICKS, route: '/picks/' }] },
        { label: 'AI', source: 'ai', runId: 'run_move', history: false }
      )
    );
    expect(await s.completeRun('AI: Move Staff picks back')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await linkHero(s, { type: 'url', target: 'https://books.example/picks/' });
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(review!.revert).toEqual({ ok: true });
  });

  it('treats a later link to an address the turn took over from another page as depending on it', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'site.update', baseUrl: 'https://books.example' }] }, { label: 'Set website address' }));
    const [, about] = s.state.site.pageOrder;
    // About's old address /help/ stays kept for About when it moves away.
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: about, route: '/help/' }] }, { label: 'Move About' }));
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: about, route: '/about-us/' }] }, { label: 'Move About again' }));
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Support', route: '/support/' }] }, { label: 'Add page' })
    );
    expect(await s.beginRun('run_take')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'page.update', pageId: PICKS, route: '/help/' }] },
        { label: 'AI', source: 'ai', runId: 'run_take', history: false }
      )
    );
    expect(await s.completeRun('AI: Move Support to /help/')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await linkHero(s, { type: 'url', target: 'https://books.example/help/' });
    expect((await s.reviewAiEntry(entryId)).review!.later.map((l) => l.relation)).toEqual(['depends']);
  });

  it('counts only links a later change added beyond those the page held when the turn ended', async () => {
    const { s } = await make();
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/' }] }, { label: 'Add page' })
    );
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: PICKS, draft: true }] }, { label: 'Make draft' }));
    await linkHero(s, { type: 'page', target: PICKS });
    expect(await s.beginRun('run_publish')).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'page.update', pageId: PICKS, draft: false }] },
        { label: 'AI', source: 'ai', runId: 'run_publish', history: false }
      )
    );
    expect(await s.completeRun('AI: Publish Staff picks')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    // A second link added and taken out again: what is left is the link Home already had.
    const second = (value: unknown) =>
      ok(
        s.apply(
          {
            operations: [
              { type: 'instance.setProp', owner: { kind: 'page', id: homeId(s) }, nodeId: hero(s), prop: 'secondaryLink', value }
            ]
          },
          { label: 'Change second link' }
        )
      );
    await second({ type: 'page', target: PICKS });
    await second({ type: 'none', target: '' });
    expect((await s.reviewAiEntry(entryId)).review!.later.map((l) => l.relation)).toEqual(['separate', 'separate']);
  });

  it('reads a typed link on the public URL the turn moved the site to when checking for draft links', async () => {
    const { s } = await make();
    await ok(s.apply({ operations: [{ type: 'site.update', baseUrl: 'https://old.example' }] }, { label: 'Set website address' }));
    await ok(
      s.apply({ operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/' }] }, { label: 'Add page' })
    );
    await ok(s.apply({ operations: [{ type: 'page.update', pageId: PICKS, draft: true }] }, { label: 'Make draft' }));
    // Typed on the address the site is about to move to.
    await linkHero(s, { type: 'url', target: 'https://books.example/staff-picks/' });
    expect(await s.beginRun('run_launch')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'site.update', baseUrl: 'https://books.example' },
            { type: 'page.update', pageId: PICKS, draft: false }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_launch', history: false }
      )
    );
    expect(await s.completeRun('AI: Launch on the new address')).toBe(true);
    const entryId = s.historyInfo().entries.at(-1)!.id;
    await setHomeTitle(s, 'Kept');
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later.map((l) => l.relation)).toEqual(['separate']);
    expect(review!.revert).toEqual({
      ok: false,
      reason: expect.stringMatching(/^Undoing it on its own would leave a problem: a published page would link to a draft/)
    });
  });

  it('treats a later change to the site settings the turn also changed as depending on it', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Field Notes' }] }, { label: 'Rename site' }));
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later[0]).toMatchObject({
      relation: 'depends',
      reason: 'It changes the site settings, header or footer, which this turn changed too.'
    });
    // The rename shows wherever the site shows its name, each with the value it had.
    expect(review!.later[0].changes).toEqual(
      expect.arrayContaining([
        { owner: 'Site settings', property: 'Site name', change: 'changed', before: 'Field Notes Bookshop', after: 'Field Notes' },
        {
          owner: 'Footer',
          property: 'Copyright',
          change: 'changed',
          before: expect.stringMatching(/ Field Notes Bookshop\. All rights reserved\.$/),
          after: expect.stringMatching(/ Field Notes\. All rights reserved\.$/)
        }
      ])
    );
    expect(review!.revert.ok).toBe(false);
    const before = unchanged(s);
    expect((await s.revertAiEntry(entryId, { revision: review!.revision, history: review!.history })).ok).toBe(false);
    expect(unchanged(s)).toEqual(before);
  });

  it('refuses a review that is out of date, a busy AI, and a step that is not an AI turn', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'First');
    const { review } = await s.reviewAiEntry(entryId);
    await setHomeTitle(s, 'Second');
    expect(await s.revertAiEntry(entryId, { revision: review!.revision })).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(s.state.pages[PICKS]).toBeDefined();
    // History moved without the revision moving (steps let go): what the review said no longer holds.
    const fresh = (await s.reviewAiEntry(entryId)).review!;
    expect(await s.revertAiEntry(entryId, { revision: fresh.revision, history: `${fresh.history}x` })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(s.state.pages[PICKS]).toBeDefined();
    const titleStep = s.historyInfo().entries.at(-1)!.id;
    expect(await s.reviewAiEntry(titleStep)).toEqual({ ok: false, message: 'That change was not made by the AI.' });
    await s.beginRun('run_busy');
    expect(await s.revertAiEntry(entryId, { revision: s.revision })).toMatchObject({ ok: false, error: { code: 'BUSY' } });
  });

  it('says an undone turn is already undone, and counts the undone changes a revert would leave no longer redoable', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await ok(s.undo());
    expect((await s.reviewAiEntry(entryId)).review).toMatchObject({
      applied: false,
      later: [],
      redoable: 1,
      revert: { ok: false, reason: 'It is already undone.' }
    });
    await ok(s.redo());
    await setHomeTitle(s, 'Kept');
    await setHomeTitle(s, 'Undone');
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Also undone' }] }, { label: 'Rename site' }));
    await ok(s.undo());
    await ok(s.undo());
    const { review } = await s.reviewAiEntry(entryId);
    expect(review).toMatchObject({ redoable: 2, revert: { ok: true } });
    expect(review!.later.map((l) => l.label)).toEqual(['Change browser title (Home)']);
    // Taken back on its own, the two undone changes leave redo.
    await ok(s.revertAiEntry(entryId, { revision: review!.revision, history: review!.history }));
    expect(s.historyInfo().canRedo).toBe(false);
    expect(s.state.pages[homeId(s)].seo.title).toBe('Kept');
  });
});

describe('reviewing an AI turn that changed more than documents (#2274)', () => {
  const LEAD = 'src/routes/api/lead/+server.ts';
  const note = (id: string, text: string): LiveNote => ({
    id,
    text,
    authorName: 'AI',
    authorRole: 'host',
    createdAt: 1,
    pageId: 'p1',
    target: null,
    resolved: false
  });

  it('shows an endpoint turn whole, with what came after it, and says why it can only be undone whole', async () => {
    const { s } = await make();
    const runId = 'run_lead';
    expect(await s.beginRun(runId)).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'page.create', pageId: PICKS, title: 'Staff picks', route: '/staff-picks/', layoutId: 'intro' }] },
        { label: 'AI', source: 'ai', runId, history: false }
      )
    );
    expect(await s.writeRunFiles(runId, [{ path: LEAD, expected: null, next: 'export const POST = () => new Response("ok");\n' }])).toEqual(
      { ok: true }
    );
    expect(await s.completeRun('AI: Lead form endpoint')).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === runId)!.id;
    await setHomeTitle(s, 'Later');
    const r = await s.reviewAiEntry(entryId);
    expect(r.ok).toBe(true);
    const review = r.review!;
    expect(review).toMatchObject({
      label: 'AI: Lead form endpoint',
      applied: true,
      revert: { ok: false, reason: expect.stringContaining('API endpoints') }
    });
    const text = review.changes.map(stepChangeText);
    expect(text).toContain('Code in API endpoint /api/lead: added');
    expect(text.some((t) => / in Staff picks: /.test(t))).toBe(true);
    expect(review.later.map((l) => l.label)).toEqual(['Change browser title (Home)']);
    // History's step back through it is still offered, as the way to take the turn back.
    const plan = reviewPlan(review, s.historyInfo().entries);
    expect(plan.step).toMatchObject({ direction: 'undo', count: 2 });
    // And taking it back on its own is refused, changing nothing.
    const before = unchanged(s);
    expect(await s.revertAiEntry(entryId, { revision: review.revision, history: review.history })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: review.revert.ok ? '' : review.revert.reason }
    });
    expect(unchanged(s)).toEqual(before);
  });

  it('names the notes a note-only turn pinned and resolved, and takes them back on its own', async () => {
    const { s } = await make();
    const earlier = await addStaffPicks(s);
    const runId = 'run_notes';
    const changes: NoteChange[] = [
      { kind: 'pin', note: note('n-pinned01', 'Check the hours') },
      { kind: 'resolve', id: 'n-guest001', resolved: true }
    ];
    expect(await s.beginRun(runId)).toBeNull();
    expect(await s.completeRun('AI: Tidy the notes', undefined, undefined, changes)).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === runId)!.id;
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.changes.map(stepChangeText)).toEqual(['Note in Pinned notes: added', 'Resolved in Pinned notes: 1 note resolved']);
    expect(review!.revert).toEqual({ ok: true });
    await ok(s.revertAiEntry(entryId, { revision: review!.revision, history: review!.history }));
    // An earlier turn's review names the notes the later steps changed: the turn, then the step that took it back.
    const later = (await s.reviewAiEntry(earlier)).review!.later;
    expect(later.map((l) => [l.label, l.changes.map(stepChangeText)])).toEqual([
      ['AI: Tidy the notes', ['Note in Pinned notes: added', 'Resolved in Pinned notes: 1 note resolved']],
      ['Undo AI turn: Tidy the notes', ['Note in Pinned notes: removed', 'Resolved in Pinned notes: 1 note reopened']]
    ]);
  });

  it('words endpoint, declaration and note changes', () => {
    expect(
      sideChanges({
        files: {
          [LEAD]: { before: 'a', after: null },
          'src/env-names.json': { before: null, after: 'b' },
          'src/env.js': { before: 'c', after: 'd' }
        },
        notes: [
          { kind: 'pin', note: note('n-a', 'One') },
          { kind: 'pin', note: note('n-b', 'Two') },
          { kind: 'resolve', id: 'n-c', resolved: false },
          { kind: 'bogus' }
        ]
      }).map(stepChangeText)
    ).toEqual([
      'Code in API endpoint /api/lead: removed',
      'Names in Environment variables: added',
      'Declarations in Environment variables: changed',
      '2 notes in Pinned notes: added',
      'Resolved in Pinned notes: 1 note reopened'
    ]);
  });
});

describe('where a turn taken back on its own stands once History lets steps go (issue 164)', () => {
  it('stays undone when its own step goes, and when the step that took it back goes too', async () => {
    const { dir, s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'Kept');
    await ok(s.revertAiEntry(entryId, { revision: s.revision }));
    // Only the newest step is kept: the turn's own step goes as applied, while the step that took it back stays.
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.map((e) => e.revertsRunId)).toEqual(['run_picks']);
    expect(standing(s)).toBe('undone');
    // Then that step goes too, applied: the turn stays undone.
    s.historyByteLimit = Infinity;
    await setHomeTitle(s, 'Later');
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.some((e) => e.revertsRunId)).toBe(false);
    expect(standing(s)).toBe('undone');
    await s.close();
    expect(standing(await reopen(dir))).toBe('undone');
  });

  it('stands applied again once the step that took it back is undone and then replaced', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'Kept');
    await ok(s.revertAiEntry(entryId, { revision: s.revision }));
    await ok(s.undo());
    expect(standing(s)).toBe('applied');
    // A new change drops the undone revert from redo: it took nothing back.
    await setHomeTitle(s, 'New');
    expect(s.historyInfo().entries.some((e) => e.revertsRunId)).toBe(false);
    expect(standing(s)).toBe('applied');
    expect(s.state.pages[PICKS]).toBeDefined();
  });

  it('stands applied once its own step has gone and the undone step that took it back is replaced', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'Kept');
    await ok(s.revertAiEntry(entryId, { revision: s.revision }));
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.map((e) => e.revertsRunId)).toEqual(['run_picks']);
    s.historyByteLimit = Infinity;
    // Undone, the revert took nothing back; replaced, it goes as undone and leaves the turn as History noted it.
    await ok(s.undo());
    expect(standing(s)).toBe('applied');
    await setHomeTitle(s, 'New');
    expect(standing(s)).toBe('applied');
    expect(s.state.pages[PICKS]).toBeDefined();
  });
});

describe('the chat card and History’s words for an earlier AI turn (issue 164)', () => {
  const reply = (runId: string, canUndo = true): ChatMessage => ({
    id: `m_${runId}`,
    role: 'assistant',
    text: '',
    time: '2026-11-25T00:00:00.000Z',
    runId,
    result: { status: 'completed', summary: 'Added Staff picks.', changes: [], validation: [], canUndo }
  });

  it('offers Review in history on the card once Undo turn has gone, and says why on the latest card', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    const card = reply('run_picks');
    // While it is the newest step, the card offers Undo turn and nothing to review.
    expect(undoableId([card], s.historyInfo())).toBe(card.id);
    expect(reviewEntryId(card, s.historyInfo(), true)).toBeUndefined();
    await setHomeTitle(s, 'November client proof');
    expect(undoableId([card], s.historyInfo())).toBeUndefined();
    expect(reviewEntryId(card, s.historyInfo(), false)).toBe(entryId);
    expect(reviewNote(card, s.historyInfo(), true, true)).toMatch(
      /^Changes were made after this turn\. Undoing its changes here keeps those later ones where they don’t depend on it: review it in History/
    );
    // An older card just offers the review, a card with nothing to review says nothing, and a turn that changed
    // nothing has none.
    expect(reviewNote(card, s.historyInfo(), false, true)).toBeUndefined();
    expect(reviewNote(card, s.historyInfo(), true, false)).toBeUndefined();
    expect(reviewEntryId(reply('run_picks', false), s.historyInfo(), false)).toBeUndefined();
    expect(reviewEntryId(reply('run_gone'), s.historyInfo(), false)).toBeUndefined();

    // Once taken back on its own, the card reads as undone, still offers the review, and an unfinished one says how
    // to bring it back.
    await ok(s.revertAiEntry(entryId, { revision: s.revision }));
    expect(reviewEntryId(card, s.historyInfo(), false)).toBe(entryId);
    expect(reviewNote(card, s.historyInfo(), true, true)).toBeUndefined();
    const unfinished: ChatMessage = { ...card, result: { ...card.result!, incomplete: true } };
    expect(standingNote(unfinished, s.historyInfo(), true)).toBe(
      'These changes were reverted, so this request can only be continued once that revert is undone.'
    );
  });

  it('says what each way back takes and keeps', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    await setHomeTitle(s, 'November client proof');
    const { review } = await s.reviewAiEntry(entryId);
    const plan = reviewPlan(review!, s.historyInfo().entries);
    expect(plan.revert).toEqual({
      ok: true,
      text: 'Takes back what this turn changed and keeps the 1 change made after it.',
      keeps: ['Change browser title (Home)']
    });
    expect(plan.step).toMatchObject({
      direction: 'undo',
      count: 2,
      text: 'Undo 2 changes',
      takes: ['Change browser title (Home)', 'AI: Add a Staff picks page'],
      note: 'Undoes this turn and the 1 change after it, newest first. You can redo them until you make a new change.'
    });
    expect(turnName(review!.label)).toBe('Add a Staff picks page');
    expect(review!.later[0].changes.map(stepChangeText)).toEqual(['Browser title in Home: added “November client proof”']);
    expect(review!.changes.map(stepChangeText)).toEqual(
      expect.arrayContaining(['Page in Staff picks: added “/staff-picks/”', 'Link in Header: added “Staff picks”'])
    );

    // With an undone change waiting to be redone, undoing the turn on its own says that change can no longer be.
    await setHomeTitle(s, 'Undone');
    await ok(s.undo());
    const withRedo = reviewPlan((await s.reviewAiEntry(entryId)).review!, s.historyInfo().entries);
    expect(withRedo.revert).toMatchObject({ ok: true, lost: '1 change you undid can no longer be redone.' });

    // Taken back on its own, a step back through it is not offered: it would undo later work and leave the turn as it is.
    await ok(s.revertAiEntry(entryId, { revision: s.revision }));
    expect(reviewPlan((await s.reviewAiEntry(entryId)).review!, s.historyInfo().entries)).toMatchObject({
      revert: { ok: false },
      step: null
    });
  });

  it('puts an undone turn back with the undone changes before it, oldest first', async () => {
    const { s } = await make();
    await setHomeTitle(s, 'Before');
    const entryId = await addStaffPicks(s);
    await ok(s.undo());
    await ok(s.undo());
    const plan = reviewPlan((await s.reviewAiEntry(entryId)).review!, s.historyInfo().entries);
    expect(plan.revert).toEqual({ ok: false, reason: 'It is already undone.' });
    expect(plan.step).toMatchObject({
      direction: 'redo',
      count: 2,
      text: 'Redo 2 changes',
      takes: ['Change browser title (Home)', 'AI: Add a Staff picks page'],
      note: 'Redoes the 1 change before it, then this turn.'
    });
  });

  it('describes sections moved on a page, and a document it can’t read, without failing the review', async () => {
    const { s } = await make();
    const entryId = await addStaffPicks(s);
    const [first] = s.state.pages[homeId(s)].rootIds;
    await ok(
      s.apply(
        { operations: [{ type: 'node.move', owner: { kind: 'page', id: homeId(s) }, nodeId: first, parentId: null, index: 2 }] },
        { label: 'Move section' }
      )
    );
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.later[0].changes).toEqual([{ owner: 'Home', property: 'Sections', change: 'changed', detail: 'Order changed' }]);
    // A text element with no tag, as no version of the editor writes it, and a code file that reads as JSON null.
    const page = { title: 'Broken', route: '/broken/', nodes: { n_x: { id: 'n_x', kind: 'text', text: 'a' } }, rootIds: ['n_x'] };
    const changed = { ...page, nodes: { n_x: { id: 'n_x', kind: 'text', text: 'b' } } };
    expect(stepChanges([{ path: 'siteorigin/pages/pg_broken.json', before: page, after: changed }], s.state)).toEqual([
      { owner: 'Broken', property: 'Details', change: 'changed' }
    ]);
    expect(stepChanges([{ path: 'src/lib/siteorigin/custom/Thing.svelte', before: 'null', after: '<p>x</p>' }], s.state)).toEqual([
      { owner: 'Thing', property: 'Component code', change: 'changed' }
    ]);
  });

  it('#2275: a new page with a theme section it brings in says the page and its sections, not a theme change or a new component', async () => {
    const { s } = await make();
    expect(Object.values(s.state.components).some((d) => d.componentId === 'hero.centered')).toBe(false);
    const lockBefore = JSON.stringify(s.state.themeLock);
    expect(await s.beginRun('run_workshops')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'page.create', pageId: 'pg_workshops', title: 'Workshops', route: '/workshops/' },
            { type: 'node.insert', owner: { kind: 'page', id: 'pg_workshops' }, parentId: null, index: 0, componentId: 'hero.centered' },
            { type: 'node.insert', owner: { kind: 'page', id: 'pg_workshops' }, parentId: null, index: 1, componentId: 'cta.banner' }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_workshops', history: false }
      )
    );
    expect(await s.completeRun('AI: Add a Workshops page')).toBe(true);
    // The section's definition and its pin were written with it.
    expect(JSON.stringify(s.state.themeLock)).not.toBe(lockBefore);
    const hero = Object.values(s.state.components).find((d) => d.componentId === 'hero.centered')!;
    expect(hero.owner).toBe('theme');
    const banner = Object.values(s.state.components).find((d) => d.componentId === 'cta.banner')!;
    const entryId = s.historyInfo().entries.find((e) => e.runId === 'run_workshops')!.id;
    const changes = (await s.reviewAiEntry(entryId)).review!.changes;
    expect(changes).toEqual([
      { owner: 'Workshops', property: 'Page', change: 'added', after: '/workshops/' },
      { owner: 'Workshops', property: 'Section', change: 'added', after: hero.name },
      { owner: 'Workshops', property: 'Section', change: 'added', after: banner.name }
    ]);
    // Taken back, the section is still named by the definition the turn wrote.
    await ok(s.undo());
    expect(s.state.components[hero.id]).toBeUndefined();
    expect((await s.reviewAiEntry(entryId)).review!.changes).toEqual(changes);
  });

  it('#2275: still says a theme switched or refreshed, a theme section brought in but not placed, changed or removed, a project component, and a page added mid-order', async () => {
    const { s } = await make();
    const lock = s.state.themeLock;
    const pin = { componentId: 'hero.centered', version: '1.0.0', hash: 'abc' };
    const LOCK = 'siteorigin/theme-lock.json';
    const DOC = 'siteorigin/components/theme_x/component.json';
    const theme = { id: 'theme_x', name: 'Centered hero', owner: 'theme', dependencies: ['theme_dep'] };
    const dep = { id: 'theme_dep', name: 'Badge', owner: 'theme' };
    const PAGE = 'siteorigin/pages/pg_workshops.json';
    const page = {
      title: 'Workshops',
      route: '/workshops/',
      rootIds: ['n_hero'],
      nodes: { n_hero: { id: 'n_hero', kind: 'instance', definitionId: 'theme_x', props: {} } }
    };
    const pins: typeof lock = { ...lock, components: { ...lock.components, theme_x: pin, theme_dep: { ...pin, componentId: 'badge' } } };
    const docs = [
      { path: PAGE, before: null, after: page },
      { path: DOC, before: null, after: theme },
      { path: 'siteorigin/components/theme_dep/component.json', before: null, after: dep },
      { path: LOCK, before: lock, after: pins }
    ];
    const placedRows = [
      { owner: 'Workshops', property: 'Page', change: 'added', after: '/workshops/' },
      { owner: 'Workshops', property: 'Section', change: 'added', after: 'Centered hero' }
    ];
    // Placed with what it needs, the theme the same: the page says it all, by the name the step gave the section,
    // whatever it is called since.
    expect(stepChanges(docs, s.state)).toEqual(placedRows);
    const renamed = {
      ...s.state,
      components: { ...s.state.components, theme_x: { ...Object.values(s.state.components)[0], id: 'theme_x', name: 'Renamed hero' } }
    };
    expect(stepChanges(docs, renamed)).toEqual(placedRows);
    // Placed in a collection entry's data is not placed on the site.
    const entry = {
      path: 'siteorigin/collections/books/entries/en_one.json',
      before: null,
      after: { id: 'en_one', title: 'One', values: { hero: { kind: 'instance', definitionId: 'theme_x' } } }
    };
    expect(stepChanges([entry, ...docs.slice(1)], s.state).map((c) => c.owner)).toEqual(
      expect.arrayContaining(['Centered hero', 'Site styles'])
    );
    // Brought in but placed nowhere (taken out again in the same turn): the definitions and the pins are news.
    expect(stepChanges(docs.slice(1), s.state)).toEqual([
      { owner: 'Centered hero', property: 'Component', change: 'added' },
      { owner: 'Badge', property: 'Component', change: 'added' },
      { owner: 'Site styles', property: 'Theme', change: 'changed' }
    ]);
    const withLock = (after: unknown) => stepChanges([...docs.slice(0, 3), { path: LOCK, before: lock, after }], s.state).slice(2);
    const themeRow = [{ owner: 'Site styles', property: 'Theme', change: 'changed' }];
    expect(withLock({ ...pins, theme: { ...lock.theme, id: 'other' } })).toEqual(themeRow);
    // Written again with no pin added.
    expect(withLock({ ...lock })).toEqual(themeRow);
    expect(withLock({ ...pins, theme: { ...lock.theme, version: '9.9.9' } })).toEqual(themeRow);
    expect(withLock({ ...pins, schemaVersion: lock.schemaVersion + 1 })).toEqual(themeRow);
    const [first] = Object.keys(lock.components);
    expect(withLock({ ...pins, components: { ...pins.components, [first]: { ...lock.components[first], hash: 'new' } } })).toEqual(
      themeRow
    );
    const { [first]: _gone, ...rest } = pins.components;
    expect(withLock({ ...pins, components: rest })).toEqual(themeRow);
    // A pin for something no placement brought in, or one that isn't a pin.
    expect(withLock({ ...pins, components: { ...pins.components, theme_other: pin } })).toEqual(themeRow);
    expect(withLock({ ...lock, components: { ...lock.components, theme_x: null, theme_dep: pin } })).toEqual(themeRow);
    expect(stepChanges([{ path: LOCK, before: null, after: lock }], s.state)).toEqual([
      { owner: 'Site styles', property: 'Theme', change: 'added' }
    ]);
    const at = (path: string, before: unknown, after: unknown) => stepChanges([{ path, before, after }], s.state);
    expect(at(DOC, theme, { ...theme, name: 'Centered hero 2' })).toEqual([
      { owner: 'Centered hero 2', property: 'Component', change: 'changed' }
    ]);
    expect(at(DOC, theme, null)).toEqual([{ owner: 'Centered hero', property: 'Component', change: 'removed' }]);
    // A project component is the author's own, placed or not.
    expect(
      stepChanges([docs[0], { path: DOC, before: null, after: { ...theme, owner: 'project', name: 'Shop' } }], s.state)
    ).toContainEqual({ owner: 'Shop', property: 'Component', change: 'added' });
    // The site's page order: a page added at the end says nothing of it, one put in the middle does.
    const site = (pageOrder: string[]) => ({ ...s.state.site, pageOrder });
    const order = s.state.site.pageOrder;
    expect(at('siteorigin/site.json', site(order), site([...order, 'pg_workshops']))).toEqual([]);
    expect(at('siteorigin/site.json', site(order), site([order[0], 'pg_workshops', ...order.slice(1)]))).toEqual([
      { owner: 'Site settings', property: 'Page order', change: 'changed' }
    ]);
  });

  it('#1910: names a change to the not-found page’s wording, in any language, apart from the rest of the site’s wording', async () => {
    const { s } = await make();
    const site = (visitorText?: unknown) => ({ ...s.state.site, visitorText });
    const change = (before: unknown, after: unknown) =>
      stepChanges([{ path: 'siteorigin/site.json', before: site(before), after: site(after) }], s.state).find((c) =>
        c.property.endsWith('wording')
      )?.property;
    expect(change(undefined, { ur: { notFoundHeading: 'صفحہ نہیں ملا' } })).toBe('Not-found page wording');
    expect(change({ en: { menu: 'Menu', notFoundHeading: 'Lost?' } }, { en: { menu: 'Menu' } })).toBe('Not-found page wording');
    expect(change(undefined, { ur: { notFoundHeading: 'صفحہ نہیں ملا', menu: 'مینو' } })).toBe('Site wording');
    expect(change({ en: { menu: 'Menu' } }, { en: { menu: 'Open' } })).toBe('Site wording');
  });

  it('words a value changed, removed, and one with no single value', () => {
    expect(stepChangeText({ owner: 'Site settings', property: 'Site name', change: 'changed', before: 'A', after: 'B' })).toBe(
      'Site name in Site settings: “A” → “B”'
    );
    expect(stepChangeText({ owner: 'Header', property: 'Link', change: 'removed', before: 'Staff picks' })).toBe(
      'Link in Header: removed “Staff picks”'
    );
    expect(stepChangeText({ owner: 'Home', property: 'Content', change: 'changed', detail: '1 element added' })).toBe(
      'Content in Home: 1 element added'
    );
    expect(stepChangeText({ owner: 'Site styles', property: 'Theme', change: 'changed' })).toBe('Theme in Site styles: changed');
    expect(stepChangeText({ owner: 'Library', property: 'File', change: 'removed' })).toBe('File in Library: removed');
    expect(stepChangeText({ owner: 'Shop', property: 'Component', change: 'added' })).toBe('Component in Shop: added');
  });
});
