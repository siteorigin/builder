/**
 * An AI turn's changes on its card, one row each (#4549): what each changed, undoing one on its own while the turn's
 * others stay, undoing the rest together, and keeping them when asked to review them. A change something has edited
 * since is refused rather than overwritten, and so is one another change of the same turn needs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { headerMenu } from '@engine/tree';
import { canCarryOn, itemsUndone, runStanding, turnState } from '@shared/turns';
import type { AiTurnChanges, ChatMessage } from '@shared/api';
import { ProjectSession } from '../../src/main/project/session';
import { pageOrderWith } from '../../src/main/project/turn-review';
import { packageImport } from '../../src/main/project/endpoints';
import { turnRows } from '../../src/main/project/turn-review';
import { componentDocPath } from '../../src/main/project/documents';
import { reviewPlan } from '../../src/renderer/src/lib/turn-review';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-turn-changes-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Field Notes Bookshop', false));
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

const RUN = 'run_two';
const FAQ = 'pg_faqpage';
const pagePath = (id: string) => `siteorigin/pages/${id}.json`;
const homeId = (s: ProjectSession) => s.state.site.homePageId;
const aboutId = (s: ProjectSession) => s.state.site.pageOrder.find((id) => id !== homeId(s))!;
const seoTitle = (s: ProjectSession, id: string) => s.state.pages[id]?.seo.title;
const menuTargets = (s: ProjectSession) =>
  ((headerMenu(s.state)?.node.props.links ?? []) as Array<{ link: { target: string } }>).map((l) => l.link.target);
const standing = (s: ProjectSession) => runStanding(RUN, s.historyInfo());
/** The turn as its card reads it from History. */
const card = (s: ProjectSession) =>
  turnState(
    {
      runId: RUN,
      text: '',
      result: { status: 'partial', summary: 'Done so far.', changes: [], validation: [], canUndo: true, incomplete: true }
    } as Pick<ChatMessage, 'runId' | 'result' | 'text'>,
    s.historyInfo()
  );
const setTitle = (s: ProjectSession, pageId: string, title: string) =>
  ok(s.apply({ operations: [{ type: 'page.update', pageId, seoTitle: title }] }, { label: 'Change browser title' }));
const reviewed = (s: ProjectSession) => {
  const h = s.historyInfo();
  return { revision: s.revision, history: `${h.entries.filter((e) => e.applied).length}:${h.entries.map((e) => e.id).join(',')}` };
};

/** The AI gives Home and About new browser titles and adds an FAQ page, left out of the menu: one History step. */
async function threeChanges(s: ProjectSession, menu = false) {
  expect(await s.beginRun(RUN)).toBeNull();
  await ok(
    s.apply(
      {
        operations: [
          { type: 'page.update', pageId: homeId(s), seoTitle: 'Home, by AI' },
          { type: 'page.update', pageId: aboutId(s), seoTitle: 'About, by AI' },
          { type: 'page.create', pageId: FAQ, title: 'FAQ', route: '/faq/', layoutId: 'intro', addToNavigation: menu }
        ]
      },
      { label: 'AI', source: 'ai', runId: RUN, history: false }
    )
  );
  expect(await s.completeRun('AI: Retitle pages and add an FAQ')).toBe(true);
  return s.historyInfo().entries.find((e) => e.runId === RUN)!.id;
}
const rows = async (s: ProjectSession, entryId: string) => {
  const r = (await s.aiTurnChanges(entryId)) as Extract<AiTurnChanges, { state: 'found' }>;
  expect(r.state).toBe('found');
  return r.rows;
};

describe('an AI turn’s changes, one row each (#4549)', () => {
  it('lists each page the turn changed with what changed in it and where it is, and leaves the page order to the page', async () => {
    const { s } = await make();
    const entryId = await threeChanges(s);
    const list = await rows(s, entryId);
    const byKey = (key: string) => list.find((r) => r.key === key)!;
    expect(list.map((r) => [r.key, r.kind, r.name, r.change]).sort()).toEqual(
      [
        [pagePath(homeId(s)), 'page', s.state.pages[homeId(s)].title, 'changed'],
        [pagePath(aboutId(s)), 'page', s.state.pages[aboutId(s)].title, 'changed'],
        [pagePath(FAQ), 'page', 'FAQ', 'added']
      ].sort()
    );
    expect(byKey(pagePath(homeId(s))).changes).toEqual([
      { owner: s.state.pages[homeId(s)].title, property: 'Browser title', change: 'added', after: 'Home, by AI' }
    ]);
    expect(byKey(pagePath(FAQ)).target).toEqual({ label: 'FAQ', pageId: FAQ });
    // Reading them writes nothing.
    expect(s.historyInfo().entries.at(-1)!.id).toBe(entryId);
  });

  it('undoes one page on its own, keeping the turn’s others, then the rest together, as steps Undo and Redo walk through', async () => {
    const { dir, s } = await make();
    const entryId = await threeChanges(s);
    const order = s.state.site.pageOrder;
    // The FAQ page goes, with its place in the page order; Home and About keep the AI's titles.
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)]));
    expect(s.state.pages[FAQ]).toBeUndefined();
    expect(s.state.site.pageOrder).toEqual(order.filter((id) => id !== FAQ));
    expect(seoTitle(s, homeId(s))).toBe('Home, by AI');
    expect(seoTitle(s, aboutId(s))).toBe('About, by AI');
    const step = s.historyInfo().entries.at(-1)!;
    expect(step).toMatchObject({ label: 'Undo AI change: FAQ', source: 'user', revertsItems: { runId: RUN, keys: [pagePath(FAQ)] } });
    expect(step.revertsRunId).toBeUndefined();
    // Still applied, but not all of it: an unfinished turn can't be continued as if it were.
    expect(standing(s)).toBe('applied');
    expect(card(s)?.partlyUndone).toBe(true);
    expect(canCarryOn(card(s))).toBe(false);
    expect([...itemsUndone(RUN, s.historyInfo())]).toEqual([pagePath(FAQ)]);
    // Undoing it again is refused, and says so.
    expect(await s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)])).toMatchObject({
      ok: false,
      error: { message: '“FAQ” was already undone on its own. Undo that change in History to bring it back.' }
    });

    // Undo all: the rest, in one step that takes back the turn.
    const { review } = await s.reviewAiEntry(entryId);
    expect(review!.items?.map((i) => i.key).sort()).toEqual([pagePath(homeId(s)), pagePath(aboutId(s))].sort());
    expect(review!.revert).toEqual({ ok: true });
    await ok(s.revertAiEntry(entryId, reviewed(s)));
    expect(seoTitle(s, homeId(s))).not.toBe('Home, by AI');
    expect(seoTitle(s, aboutId(s))).not.toBe('About, by AI');
    expect(s.historyInfo().entries.at(-1)).toMatchObject({
      label: 'Undo AI turn: Retitle pages and add an FAQ',
      revertsRunId: RUN,
      revertsItems: { runId: RUN, keys: [pagePath(homeId(s)), pagePath(aboutId(s))].sort() }
    });
    expect(standing(s)).toBe('undone');

    // Undo brings back Home and About and leaves FAQ undone; Redo takes the turn back again.
    await ok(s.undo());
    expect(seoTitle(s, homeId(s))).toBe('Home, by AI');
    expect(s.state.pages[FAQ]).toBeUndefined();
    expect(standing(s)).toBe('applied');
    expect(card(s)?.partlyUndone).toBe(true);
    await ok(s.undo());
    expect(s.state.pages[FAQ]?.title).toBe('FAQ');
    expect(s.state.site.pageOrder).toEqual(order);
    expect(card(s)?.partlyUndone).toBe(false);
    expect(canCarryOn(card(s))).toBe(true);
    await ok(s.redo());
    await ok(s.redo());
    expect(standing(s)).toBe('undone');

    await s.close();
    const s2 = await reopen(dir);
    expect(runStanding(RUN, s2.historyInfo())).toBe('undone');
    expect(s2.state.pages[FAQ]).toBeUndefined();
  });

  it('refuses a change something edited since, and one another change of the turn needs, and undoes the rest', async () => {
    const { s } = await make();
    const entryId = await threeChanges(s, true);
    const list = await rows(s, entryId);
    // The menu link to FAQ is the site settings' change, so FAQ can't go without it.
    expect(list.map((r) => r.kind).sort()).toEqual(['page', 'page', 'page', 'site']);
    const site = list.find((r) => r.kind === 'site')!;
    expect(site.changes).toEqual(expect.arrayContaining([{ owner: 'Header', property: 'Link', change: 'added', after: 'FAQ' }]));
    const faq = await s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)]);
    expect(faq).toMatchObject({
      ok: false,
      error: {
        code: 'CONFLICT',
        message: 'Undoing it on its own would leave a problem: Header: a link points to a page that no longer exists.'
      }
    });
    expect(s.state.pages[FAQ]).toBeDefined();

    // Home is edited since: undoing the AI's Home title would overwrite it, so it is refused and both stay.
    await setTitle(s, homeId(s), 'Mine');
    const home = await s.reviewAiEntry(entryId, [pagePath(homeId(s))]);
    expect(home.review!.items).toEqual([{ key: pagePath(homeId(s)), name: s.state.pages[homeId(s)].title }]);
    expect(home.review!.later).toMatchObject([{ relation: 'depends' }]);
    expect(home.review!.revert).toEqual({
      ok: false,
      reason: 'A later change depends on it, so it can only be undone together with that change.'
    });
    expect(await s.revertAiEntry(entryId, reviewed(s), [pagePath(homeId(s))])).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(seoTitle(s, homeId(s))).toBe('Mine');

    // About, which nothing touched since, goes back on its own; Home keeps the author's title, FAQ stays with its link.
    // History's review of it alone says what it takes back and what it keeps.
    const about = await s.reviewAiEntry(entryId, [pagePath(aboutId(s))]);
    expect(reviewPlan(about.review!, s.historyInfo().entries).revert).toMatchObject({
      ok: true,
      text: 'Takes back this change and keeps the turn’s other changes and the 1 change made after it.'
    });
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(aboutId(s))]));
    expect(seoTitle(s, aboutId(s))).not.toBe('About, by AI');
    expect(seoTitle(s, homeId(s))).toBe('Mine');
    expect(menuTargets(s)).toContain(FAQ);
    // The menu link goes back on its own, and FAQ stays in the page order; then FAQ can go too.
    await ok(s.revertAiEntry(entryId, reviewed(s), [site.key]));
    expect(menuTargets(s)).not.toContain(FAQ);
    expect(s.state.site.pageOrder).toContain(FAQ);
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)]));
    expect(s.state.pages[FAQ]).toBeUndefined();
    expect(s.state.site.pageOrder).not.toContain(FAQ);
    // Home, edited since, is all that is left of the turn.
    expect(standing(s)).toBe('applied');
    expect([...itemsUndone(RUN, s.historyInfo())].sort()).toEqual([pagePath(aboutId(s)), pagePath(FAQ), site.key].sort());
  });

  it('refuses a review that is out of date, a change that is not the turn’s, and a busy AI', async () => {
    const { s } = await make();
    const entryId = await threeChanges(s);
    const at = reviewed(s);
    await setTitle(s, aboutId(s), 'Moved on');
    expect(await s.revertAiEntry(entryId, at, [pagePath(FAQ)])).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(await s.revertAiEntry(entryId, reviewed(s), ['siteorigin/pages/nope.json'])).toMatchObject({
      ok: false,
      error: { message: 'That change is not one of this turn’s.' }
    });
    expect(s.state.pages[FAQ]).toBeDefined();
    await s.beginRun('run_busy');
    expect(await s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)])).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    expect(await s.keepAiItems(entryId, [pagePath(FAQ)])).toEqual({ ok: false, message: 'Wait for the AI to finish, then try again.' });
  });

  it('keeps changes the author chose to keep on the turn’s step, with nothing to undo, and remembers it', async () => {
    const { dir, s } = await make();
    const entryId = await threeChanges(s);
    await ok(s.undo());
    await ok(s.redo());
    const before = { revision: s.revision, canRedo: s.historyInfo().canRedo, steps: s.historyInfo().entries.length };
    expect(await s.keepAiItems(entryId, [pagePath(FAQ)])).toEqual({ ok: true });
    expect(s.historyInfo().entries.find((e) => e.id === entryId)?.kept).toEqual([pagePath(FAQ)]);
    // No change to the project, no step, and Redo is as it was.
    expect({ revision: s.revision, canRedo: s.historyInfo().canRedo, steps: s.historyInfo().entries.length }).toEqual(before);
    expect(await s.keepAiItems(entryId, ['siteorigin/pages/nope.json'])).toEqual({
      ok: false,
      message: 'That change is not one of this turn’s.'
    });
    // An undone change isn't kept.
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(aboutId(s))]));
    expect(await s.keepAiItems(entryId, [pagePath(aboutId(s))])).toEqual({ ok: false, message: 'That change was undone.' });
    // Keep all: every change not undone, in one write however many the turn made.
    const rows = ((await s.aiTurnChanges(entryId)) as Extract<AiTurnChanges, { state: 'found' }>).rows.map((r) => r.key);
    const all = rows.filter((k) => k !== pagePath(aboutId(s))).sort();
    expect(all).toEqual([pagePath(FAQ), pagePath(homeId(s))].sort());
    const steps = s.historyInfo().entries.length;
    // Not once History has moved from what the card showed: a change it showed as undone may be back.
    expect(await s.keepAiItems(entryId, null, 'as it was')).toEqual({
      ok: false,
      message: 'History changed. Look at the turn again, then keep it.'
    });
    expect(s.historyInfo().entries.find((e) => e.id === entryId)?.kept).toEqual([pagePath(FAQ)]);
    expect(await s.keepAiItems(entryId, null, reviewed(s).history)).toEqual({ ok: true });
    expect(s.historyInfo().entries.find((e) => e.id === entryId)?.kept).toEqual(all);
    expect(s.historyInfo().entries.length).toBe(steps);
    await s.close();
    const s2 = await reopen(dir);
    expect(s2.historyInfo().entries.find((e) => e.id === entryId)?.kept).toEqual(all);
  });
});

describe('where an API endpoint’s # import leads (#4549)', () => {
  it('resolves it to the key itself, else to every pattern that matches it, every * of the target taking its part', () => {
    const imports = {
      '#lib/*': './src/lib/*',
      '#receipts/*': './src/lib/custom/Receipt-*.svelte',
      '#receipts/Paid': './src/lib/server/db.ts',
      '#receipts/fixed/*': './src/lib/custom/Fixed.svelte',
      '#twice/*': './src/lib/custom/*-*.svelte',
      '#cond': { node: './src/lib/custom/A.svelte', default: './src/lib/custom/B.svelte' },
      '#lib/server/*.js': './src/lib/server/*.ts'
    };
    expect(packageImport(imports, '#lib/server/db')).toEqual(['src/lib/server/db']);
    // Node takes the longer part before the *, Vite may rank them otherwise: either may be the one.
    expect(packageImport(imports, '#lib/server/db.js').sort()).toEqual(['src/lib/server/db.js', 'src/lib/server/db.ts']);
    expect(packageImport(imports, '#receipts/Card')).toEqual(['src/lib/custom/Receipt-Card.svelte']);
    // A key written whole comes before any pattern.
    expect(packageImport(imports, '#receipts/Paid')).toEqual(['src/lib/server/db.ts']);
    expect(packageImport(imports, '#receipts/fixed/anything')).toContain('src/lib/custom/Fixed.svelte');
    expect(packageImport(imports, '#twice/Receipt')).toEqual(['src/lib/custom/Receipt-Receipt.svelte']);
    expect(packageImport(imports, '#cond').sort()).toEqual(['src/lib/custom/A.svelte', 'src/lib/custom/B.svelte']);
    expect(packageImport(imports, '#receipts/')).toEqual([]);
    expect(packageImport({ '#raw': './src/lib/custom/A.svelte?raw' }, '#raw')).toEqual(['src/lib/custom/A.svelte']);
    expect(packageImport({ '#n': './src/./lib/../lib/custom/A.svelte' }, '#n')).toEqual(['src/lib/custom/A.svelte']);
    expect(packageImport({ '#f': './src/lib/custom/A.svelte#part' }, '#f')).toEqual([
      'src/lib/custom/A.svelte#part',
      'src/lib/custom/A.svelte'
    ]);
    // A folder target takes the part on its end; a folder key the rest of the specifier.
    expect(packageImport({ '#c-*': './src/lib/custom/' }, '#c-A.svelte')).toEqual(['src/lib/custom/', 'src/lib/custom/A.svelte']);
    expect(packageImport({ '#lib/': './src/lib/' }, '#lib/custom/A.svelte')).toEqual(['src/lib/custom/A.svelte']);
    expect(packageImport(imports, '#nothing')).toEqual([]);
  });
});

describe('what a turn’s rows are made of (#4549)', () => {
  const page = (title: string, extra = {}) => ({ title, route: `/${title.toLowerCase()}/`, nodes: {}, rootIds: [], ...extra });
  it('groups a code component’s definition with its code, and a source with its converter, and leaves out what another row says', () => {
    const state = createStarterState('business', 'Field Notes Bookshop', false);
    const code = 'src/lib/siteorigin/custom/Banner.svelte';
    const { rows, silent } = turnRows(
      [
        {
          path: componentDocPath('cmp_banner'),
          before: null,
          after: { id: 'cmp_banner', name: 'Banner', owner: 'project', kind: 'code', sourcePath: code }
        },
        { path: code, before: null, after: '<p>Banner</p>\n' },
        { path: 'siteorigin/sources/books/source.json', before: { name: 'Books' }, after: { name: 'Books', url: 'x' } },
        { path: 'siteorigin/sources/books/converter.mjs', before: 'export default 1;\n', after: 'export default 2;\n' },
        { path: pagePath('pg_new'), before: null, after: page('New') },
        {
          path: 'siteorigin/site.json',
          before: { ...state.site, pageOrder: state.site.pageOrder },
          after: { ...state.site, pageOrder: [...state.site.pageOrder, 'pg_new'] }
        }
      ],
      { 'src/routes/api/lead/+server.ts': { before: null, after: 'export const POST = () => new Response();\n' } },
      [{ owner: 'Pinned notes', property: 'Note', change: 'added' }],
      state
    );
    expect(rows.map((r) => [r.key, r.kind, r.name, r.change])).toEqual([
      [componentDocPath('cmp_banner'), 'code', 'Banner', 'added'],
      ['siteorigin/sources/books/source.json', 'source', 'Books', 'changed'],
      [pagePath('pg_new'), 'page', 'New', 'added'],
      ['file:src/routes/api/lead/+server.ts', 'endpoint', 'API endpoint /api/lead', 'added'],
      ['notes', 'notes', 'Pinned notes', 'changed']
    ]);
    expect(rows[0].paths).toEqual([componentDocPath('cmp_banner'), code]);
    expect(rows[0].text).toEqual({ before: '', after: '<p>Banner</p>\n' });
    expect(rows[0].target).toEqual({ label: 'Banner', definitionId: 'cmp_banner', owner: { kind: 'component', id: 'cmp_banner' } });
    expect(rows[1].paths).toEqual(['siteorigin/sources/books/source.json', 'siteorigin/sources/books/converter.mjs']);
    expect(rows[1].text).toEqual({ before: 'export default 1;\n', after: 'export default 2;\n' });
    expect(rows[3]).toMatchObject({
      files: ['src/routes/api/lead/+server.ts'],
      text: { before: '', after: 'export const POST = () => new Response();\n' }
    });
    expect(rows[4].notes).toBe(true);
    // The page order alone is the new page's to say.
    expect(silent).toEqual(['siteorigin/site.json']);
  });

  it('keeps each page the turn added or deleted in the page order while it is there, where it was', () => {
    const versions = [
      { path: pagePath('b'), before: null, after: page('B') },
      { path: pagePath('d'), before: page('D'), after: null },
      { path: 'siteorigin/site.json', before: { pageOrder: ['a', 'd', 'e'] }, after: { pageOrder: ['a', 'b', 'e'] } }
    ];
    const order = ['a', 'b', 'e', 'x'];
    expect(pageOrderWith(order, { a: 1, b: 1, e: 1, x: 1 }, versions)).toBe(order);
    expect(pageOrderWith(order, { a: 1, e: 1, x: 1 }, versions)).toEqual(['a', 'e', 'x']);
    expect(pageOrderWith(order, { a: 1, b: 1, d: 1, e: 1, x: 1 }, versions)).toEqual(['a', 'd', 'b', 'e', 'x']);
    expect(pageOrderWith(['e', 'x'], { d: 1, e: 1, x: 1 }, versions)).toEqual(['d', 'e', 'x']);
    // The page order put back from before the turn: the pages it added that stay keep the places they have now.
    const added = [
      { path: pagePath('zulu'), before: null, after: page('Zulu') },
      { path: pagePath('alfa'), before: null, after: page('Alfa') },
      { path: 'siteorigin/site.json', before: { pageOrder: ['a', 'e'] }, after: { pageOrder: ['a', 'zulu', 'e', 'alfa'] } }
    ];
    expect(pageOrderWith(['a', 'e'], { a: 1, e: 1, zulu: 1, alfa: 1 }, added, ['a', 'zulu', 'e', 'alfa'])).toEqual([
      'a',
      'zulu',
      'e',
      'alfa'
    ]);
    // Read in the order they have now, whatever order the turn's step lists them in.
    expect(pageOrderWith(['a', 'e'], { a: 1, e: 1, zulu: 1, alfa: 1 }, [...added].reverse(), ['a', 'zulu', 'e', 'alfa'])).toEqual([
      'a',
      'zulu',
      'e',
      'alfa'
    ]);
    // Pages the turn moved go back to their old places; those it added keep their order among themselves.
    const moved = [
      { path: pagePath('y'), before: null, after: page('Y') },
      { path: pagePath('x'), before: null, after: page('X') },
      { path: 'siteorigin/site.json', before: { pageOrder: ['h', 'a', 'b'] }, after: { pageOrder: ['h', 'b', 'y', 'a', 'x'] } }
    ];
    expect(pageOrderWith(['h', 'a', 'b'], { h: 1, a: 1, b: 1, x: 1, y: 1 }, moved, ['h', 'b', 'y', 'a', 'x'])).toEqual([
      'h',
      'a',
      'b',
      'y',
      'x'
    ]);
  });
});

describe('what goes back with a turn’s changes, and what never does (#4549)', () => {
  it('takes back what its rows don’t say with the last of them, however it was chosen', async () => {
    const { s } = await make();
    const lockBefore = JSON.stringify(s.state.themeLock);
    // A page with a theme section on it: the section's definition and its pin belong to no row of their own.
    expect(await s.beginRun('run_workshops')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'page.create', pageId: 'pg_workshops', title: 'Workshops', route: '/workshops/' },
            { type: 'node.insert', owner: { kind: 'page', id: 'pg_workshops' }, parentId: null, index: 0, componentId: 'hero.centered' }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_workshops', history: false }
      )
    );
    expect(await s.completeRun('AI: Add a Workshops page')).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === 'run_workshops')!.id;
    const hero = Object.values(s.state.components).find((d) => d.componentId === 'hero.centered')!;
    expect((await rows(s, entryId)).map((r) => r.key)).toEqual([pagePath('pg_workshops')]);
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath('pg_workshops')]));
    expect(s.state.pages.pg_workshops).toBeUndefined();
    expect(s.state.components[hero.id]).toBeUndefined();
    expect(JSON.stringify(s.state.themeLock)).toBe(lockBefore);
    expect(runStanding('run_workshops', s.historyInfo())).toBe('undone');
  });

  it('keeps a theme section the turn brought in, with its pin, while something that stays still places it', async () => {
    const { s } = await make();
    expect(await s.beginRun('run_workshops')).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'page.create', pageId: 'pg_workshops', title: 'Workshops', route: '/workshops/' },
            { type: 'node.insert', owner: { kind: 'page', id: 'pg_workshops' }, parentId: null, index: 0, componentId: 'hero.centered' }
          ]
        },
        { label: 'AI', source: 'ai', runId: 'run_workshops', history: false }
      )
    );
    expect(await s.completeRun('AI: Add a Workshops page')).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === 'run_workshops')!.id;
    const hero = Object.values(s.state.components).find((d) => d.componentId === 'hero.centered')!;
    const lock = JSON.stringify(s.state.themeLock);
    // The author places the same section on Home afterwards.
    await ok(
      s.apply(
        { operations: [{ type: 'node.insert', owner: { kind: 'page', id: homeId(s) }, parentId: null, index: 0, definitionId: hero.id }] },
        { label: 'Add a hero' }
      )
    );
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath('pg_workshops')]));
    expect(s.state.pages.pg_workshops).toBeUndefined();
    expect(s.state.components[hero.id]).toBeDefined();
    expect(JSON.stringify(s.state.themeLock)).toBe(lock);
  });

  it('never puts back what its rows don’t say over a change made since, though one of its changes undone carried it along', async () => {
    const { s } = await make();
    // FAQ is added without a menu link: the site settings change only by the page order, which no row says.
    const entryId = await threeChanges(s);
    const order = s.state.site.pageOrder.filter((id) => id !== FAQ);
    await ok(s.apply({ operations: [{ type: 'site.update', name: 'Renamed by hand' }] }, { label: 'Rename the site' }));
    // FAQ undone on its own writes the site settings with the new name in them, and FAQ out of the page order.
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(FAQ)]));
    expect(s.state.site.name).toBe('Renamed by hand');
    // The rest goes back, and the author's name for the site stays.
    await ok(s.revertAiEntry(entryId, reviewed(s)));
    expect(seoTitle(s, homeId(s))).not.toBe('Home, by AI');
    expect(seoTitle(s, aboutId(s))).not.toBe('About, by AI');
    expect(s.state.site.name).toBe('Renamed by hand');
    expect(s.state.site.pageOrder).toEqual(order);
    expect(standing(s)).toBe('undone');
  });

  it('undoes a change of a turn that also wrote an API endpoint on its own, and the endpoint only with the whole turn', async () => {
    const { s } = await make();
    expect(await s.beginRun(RUN)).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'page.update', pageId: aboutId(s), seoTitle: 'About, by AI' },
            { type: 'component.createCode', name: 'Receipt', source: '<p>receipt</p>\n' }
          ]
        },
        { label: 'AI', source: 'ai', runId: RUN, history: false }
      )
    );
    const lead = 'src/routes/api/lead/+server.ts';
    expect(await s.writeRunFiles(RUN, [{ path: lead, expected: null, next: 'export const POST = () => new Response("ok");\n' }])).toEqual({
      ok: true
    });
    expect(await s.completeRun('AI: Lead form endpoint')).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === RUN)!.id;
    const got = (await s.aiTurnChanges(entryId)) as Extract<AiTurnChanges, { state: 'found' }>;
    expect(got.wholeOnly).toMatch(/API endpoints/);
    const file = got.rows.find((r) => r.kind === 'endpoint')!;
    // A component the endpoint may import for its server goes with it.
    const receipt = got.rows.find((r) => r.kind === 'code')!;
    expect(got.rows.filter((r) => r.wholeTurn)).toEqual([receipt, file].sort((a, b) => got.rows.indexOf(a) - got.rows.indexOf(b)));
    // The endpoint, with or without another change, the component, and all of the turn together, go back only whole:
    // with Undo, or from History.
    for (const keys of [[file.key], [file.key, pagePath(aboutId(s))], [receipt.key], undefined])
      expect(await s.revertAiEntry(entryId, reviewed(s), keys)).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: expect.stringContaining('API endpoints') }
      });
    // The browser title goes back on its own, and the endpoint stays.
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(aboutId(s))]));
    expect(seoTitle(s, aboutId(s))).not.toBe('About, by AI');
    expect(standing(s)).toBe('applied');
    expect(card(s)?.partlyUndone).toBe(true);
  });

  it('keeps a component an API endpoint made since imports, whether its change or its whole turn is undone', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun(RUN)).toBeNull();
    await ok(
      s.apply(
        {
          operations: [
            { type: 'page.update', pageId: aboutId(s), seoTitle: 'About, by AI' },
            { type: 'component.createCode', name: 'Receipt', source: '<p>receipt</p>\n' }
          ]
        },
        { label: 'AI', source: 'ai', runId: RUN, history: false }
      )
    );
    expect(await s.completeRun('AI: Add a receipt')).toBe(true);
    const entryId = s.historyInfo().entries.find((e) => e.runId === RUN)!.id;
    const receiptDef = Object.values(s.state.components).find((d) => d.name === 'Receipt')!;
    const got = (await s.aiTurnChanges(entryId)) as Extract<AiTurnChanges, { state: 'found' }>;
    const receipt = got.rows.find((r) => r.kind === 'code')!;
    // A later turn's endpoint renders it on the server.
    const api = 'src/routes/api/receipt/+server.ts';
    const file = receiptDef.sourcePath!.split('/').at(-1)!;
    expect(await s.beginRun('run_api')).toBeNull();
    expect(
      await s.writeRunFiles('run_api', [
        {
          path: api,
          expected: null,
          next: `import { render } from 'svelte/server';\nimport Receipt from '#lib/siteorigin/custom/${file}';\nexport const GET = () => new Response(render(Receipt).body);\n`
        }
      ])
    ).toEqual({ ok: true });
    expect(await s.completeRun('AI: Receipt endpoint')).toBe(true);
    for (const keys of [[receipt.key], undefined])
      expect(await s.revertAiEntry(entryId, reviewed(s), keys)).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: expect.stringContaining(`the API endpoint ${api} may import “Receipt”`) }
      });
    expect(s.state.components[receiptDef.id]).toBeDefined();
    // Its other change still goes back on its own.
    await ok(s.revertAiEntry(entryId, reviewed(s), [pagePath(aboutId(s))]));
    // Nor through an import alias of the project's that leads to it.
    const pkgPath = join(dir, 'package.json');
    const pkg = (existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : {}) as { imports?: Record<string, unknown> };
    const folder = receiptDef.sourcePath!.split('/').slice(0, -1).join('/');
    const stem = file.replace(/\.svelte$/, '');
    writeFileSync(
      pkgPath,
      JSON.stringify({
        ...pkg,
        imports: {
          ...pkg.imports,
          '#receipt': `./${receiptDef.sourcePath}`,
          '#receipt$server': `./${receiptDef.sourcePath}`,
          '#frag': `./${receiptDef.sourcePath}#source`,
          '#receipt?variant': `./${receiptDef.sourcePath}`,
          '#lower': `./${folder}/${file.toLowerCase()}`,
          '#dir-*': `./${folder}/`,
          '#parts/*': { default: `./${folder}/*.svelte` }
        }
      })
    );
    for (const from of [`'#receipt'`, `'#receipt?raw'`, `'#receipt#source?raw'`, `'#parts/${stem}'`, `/* server */ '#receipt'`]) {
      writeFileSync(join(dir, api), `import Receipt from ${from};\nexport const GET = () => new Response(String(Receipt));\n`);
      expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: expect.stringContaining(`the API endpoint ${api} may import “Receipt”`) }
      });
    }
    // Nor past a line comment, or through a template with nothing put in it; an import commented out is none.
    const refused = {
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining(`the API endpoint ${api} may import “Receipt”`) }
    };
    for (const code of [
      `import Receipt from // server\n'#receipt';`,
      'const Receipt = await import(`#receipt`);',
      `const slash = /[/*]/;\nimport Receipt from '#receipt';`,
      `import Receipt from '#receipt$server';`,
      'const Receipt = await import(`#receipt$server`);',
      "const Receipt = await import('#receipt' as const);",
      "const Receipt = await import('#receipt' satisfies string);",
      "import Receipt = require('#receipt');",
      "const Receipt = await import(<string>'#receipt');",
      "const Receipt = await import('#frag?raw');",
      "const Receipt = await import('#receipt?variant?raw');",
      "const Receipt = await import('#lower');",
      `const Receipt = await import('#dir-${file}');`,
      // Syntax this parser does not read, which the build may: every # string counts.
      `import cfg from './config.json' assert { type: 'json' };\nimport Receipt from '#receipt';`
    ]) {
      writeFileSync(join(dir, api), `${code}\nexport const GET = () => new Response(String(Receipt));\n`);
      expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject(refused);
    }
    // Nor is one only shown as text, or a type-only one, which the build erases.
    for (const code of [
      `// import Receipt from '#receipt';\nexport const GET = () => new Response('ok');`,
      "export const GET = () => new Response('import(`#receipt`);');",
      `import type Receipt from '#receipt';\nexport const GET = () => new Response('ok');`
    ]) {
      writeFileSync(join(dir, api), `${code}\n`);
      expect((await s.reviewAiEntry(entryId, [receipt.key])).review?.revert).toMatchObject({ ok: true });
    }
    // A JavaScript endpoint this parser cannot read: a # after any quote counts, a comment's quote not hiding one.
    writeFileSync(join(dir, api), `export const GET = () => new Response('ok');\n`);
    const js = 'src/routes/api/receipt-js/+server.js';
    mkdirSync(join(dir, 'src/routes/api/receipt-js'));
    writeFileSync(
      join(dir, js),
      `import cfg from './config.json' assert { type: 'json' };\nconst R = /* "#note */ await import('#receipt');\nexport const GET = () => new Response(String(R));\n`
    );
    expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining(`the API endpoint ${js} may import “Receipt”`) }
    });
    rmSync(join(dir, 'src/routes/api/receipt-js'), { recursive: true });
    // An endpoint in a hidden folder the site builds routes from counts too.
    const known = 'src/routes/.well-known/receipt/+server.ts';
    mkdirSync(join(dir, 'src/routes/.well-known/receipt'), { recursive: true });
    writeFileSync(join(dir, known), `import Receipt from '#receipt';\nexport const GET = () => new Response(String(Receipt));\n`);
    expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining(`the API endpoint ${known} may import “Receipt”`) }
    });
    rmSync(join(dir, 'src/routes/.well-known'), { recursive: true });
    // Endpoints behind a link the build follows are not read, so nothing may go.
    const outside = mkdtempSync(join(tmpdir(), 'linked-routes-'));
    writeFileSync(join(outside, '+server.ts'), `export const GET = () => new Response('ok');\n`);
    symlinkSync(outside, join(dir, 'src/routes/api/linked'), 'junction');
    expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining('not every API endpoint could be read') }
    });
    rmSync(join(dir, 'src/routes/api/linked'));
    rmSync(outside, { recursive: true });
    // The package.json nearest the endpoint is the one its # imports are read from, its paths from its own folder.
    expect(receiptDef.sourcePath).toMatch(/^src\//);
    writeFileSync(join(dir, 'src/package.json'), JSON.stringify({ imports: { '#near': `./lib/../${receiptDef.sourcePath!.slice(4)}` } }));
    writeFileSync(join(dir, api), `import Receipt from '#near';\nexport const GET = () => new Response(String(Receipt));\n`);
    expect(await s.revertAiEntry(entryId, reviewed(s), [receipt.key])).toMatchObject(refused);
    rmSync(join(dir, 'src/package.json'));
    // An alias to another file of the folder is not one to it.
    writeFileSync(join(dir, api), `import Other from '#parts/${stem}Other';\nexport const GET = () => new Response(String(Other));\n`);
    expect((await s.reviewAiEntry(entryId, [receipt.key])).review?.revert).toMatchObject({ ok: true });
    // Once nothing names it, it goes too.
    rmSync(join(dir, 'src/routes/api/receipt'), { recursive: true });
    await ok(s.revertAiEntry(entryId, reviewed(s), [receipt.key]));
    expect(s.state.components[receiptDef.id]).toBeUndefined();
  });

  it('keeps a component an API endpoint made by hand imports when its turn is undone from History', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun(RUN)).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.createCode', name: 'Receipt', source: '<p>receipt</p>\n' }] },
        { label: 'AI', source: 'ai', runId: RUN, history: false }
      )
    );
    expect(await s.completeRun('AI: Add a receipt')).toBe(true);
    const receiptDef = Object.values(s.state.components).find((d) => d.name === 'Receipt')!;
    // Written in the endpoints editor, outside History: the turn is still the newest step, which Undo takes.
    mkdirSync(join(dir, 'src/routes/api/receipt'), { recursive: true });
    writeFileSync(
      join(dir, 'src/routes/api/receipt/+server.ts'),
      `import Receipt from '#lib/siteorigin/custom/${receiptDef.sourcePath!.split('/').at(-1)}';\nexport const GET = () => new Response(String(Receipt));\n`
    );
    expect(await s.undo()).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining('src/routes/api/receipt/+server.ts may import “Receipt”') }
    });
    expect(s.state.components[receiptDef.id]).toBeDefined();
    rmSync(join(dir, 'src/routes/api/receipt'), { recursive: true });
    await ok(s.undo());
    expect(s.state.components[receiptDef.id]).toBeUndefined();
  });

  it('undoes from History a turn whose own endpoint imports the component it made, the two going together', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun(RUN)).toBeNull();
    await ok(
      s.apply(
        { operations: [{ type: 'component.createCode', name: 'Receipt', source: '<p>receipt</p>\n' }] },
        { label: 'AI', source: 'ai', runId: RUN, history: false }
      )
    );
    const receiptDef = Object.values(s.state.components).find((d) => d.name === 'Receipt')!;
    const api = 'src/routes/api/receipt/+server.ts';
    const text = `import Receipt from '#lib/siteorigin/custom/${receiptDef.sourcePath!.split('/').at(-1)}';\nexport const GET = () => new Response(String(Receipt));\n`;
    expect(await s.writeRunFiles(RUN, [{ path: api, expected: null, next: text }])).toEqual({ ok: true });
    expect(await s.completeRun('AI: Receipt and its endpoint')).toBe(true);
    // The endpoint goes with the step, so what it imports may go too.
    await ok(s.undo());
    expect(s.state.components[receiptDef.id]).toBeUndefined();
    expect(existsSync(join(dir, api))).toBe(false);
    await ok(s.redo());
    expect(s.state.components[receiptDef.id]).toBeDefined();
  });
});
