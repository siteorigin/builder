/**
 * Restoring one page, collection entry or media file from a saved version on its own (#4619): its review lists each
 * the version can put back, and putting one back leaves every other change since as it is. A page or entry goes back
 * as one ordinary History step; a media file is written in place once the author agrees to replace the one there now,
 * which is kept first in a saved version of its own. Anything at the item other than what the review saw is stale.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import type { AssetRecord } from '@shared/types';
import type { VersionReview } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { ProjectSession } from '../../src/main/project/session';
import { sha } from '../../src/main/project/fsutil';
import type { SavedVersion } from '../../src/main/project/versions';
import { inProcessGit, useTestGit } from './fixtures/git-in-process';

const git = inProcessGit();
let stopGit: () => void = () => undefined;
beforeAll(() => {
  stopGit = useTestGit(git);
});
afterAll(() => stopGit());
beforeEach(() => {
  git.enabled = false;
});

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A test run with versions in the plain store and in Git, each version left checked to be in the store it ran with. */
const both = (name: string, fn: () => Promise<void>) =>
  it.each(['objects', 'git'])(
    `${name} [%s]`,
    async (mode) => {
      git.enabled = mode === 'git';
      await fn();
      for (const d of dirs) {
        let rows: SavedVersion[] = [];
        try {
          rows = JSON.parse(readFileSync(join(d, '.siteorigin/versions/versions.json'), 'utf8')).versions;
        } catch {
          continue;
        }
        for (const v of rows) expect(!!v.git, `${v.name} is in ${mode === 'git' ? 'Git' : 'the plain store'}`).toBe(mode === 'git');
      }
    },
    30_000
  );

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-version-items-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Portfolio', false));
  open.push(s);
  return { dir, s };
}

async function ok<T extends { ok: boolean; message?: string; error?: { message: string } }>(p: Promise<T>): Promise<T> {
  const r = await p;
  expect(r.message ?? r.error?.message).toBeUndefined();
  expect(r.ok).toBe(true);
  return r;
}

const edit = (s: ProjectSession, label: string, ...operations: EditOperation[]) => ok(s.apply({ operations }, { label }));
const pagePath = (id: string) => `siteorigin/pages/${id}.json`;
const entryPath = (collection: string, id: string) => `siteorigin/collections/${collection}/entries/${id}.json`;
const item = (review: VersionReview | undefined, path: string) => review!.restorable.find((i) => i.path === path);
const names = (s: ProjectSession) => s.versionsInfo().list.map((v) => v.name);

const ASSETS = 'static/assets';
/** An imported picture as the importer leaves it, original and two smaller copies, each file with its own bytes. */
function picture(dir: string, slug: string): { asset: Omit<AssetRecord, 'id'>; files: string[]; bytes: Buffer[] } {
  mkdirSync(join(dir, ASSETS), { recursive: true });
  const original = Buffer.from(`${slug} original`.repeat(40));
  const hash = sha(original);
  const stem = `${slug}-${hash.slice(0, 8)}`;
  const files = [`${ASSETS}/${stem}.png`, `${ASSETS}/${stem}-480w.png`, `${ASSETS}/${stem}-960w.png`];
  const bytes = [original, Buffer.from(`${slug} 480`), Buffer.from(`${slug} 960`)];
  files.forEach((f, i) => writeFileSync(join(dir, f), bytes[i]));
  return {
    asset: {
      name: slug,
      file: files[0],
      mime: 'image/png',
      bytes: original.length,
      hash,
      kind: 'image',
      createdAt: new Date().toISOString(),
      variants: [
        { width: 480, file: files[1] },
        { width: 960, file: files[2] }
      ]
    },
    files,
    bytes
  };
}

describe('restoring one item of a saved version (#4619)', () => {
  both('puts back one changed page as one Undo step, keeping every other change made since', async () => {
    const { s } = await make();
    const home = s.state.site.homePageId;
    const homeTitle = s.state.pages[home].title;
    const other = s.state.site.pageOrder.find((id) => id !== home)!;
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Rename home', { type: 'page.update', pageId: home, title: 'Redesigned home' });
    await edit(s, 'Rename other', { type: 'page.update', pageId: other, title: 'Renamed other' });
    await edit(s, 'Describe', { type: 'site.update', description: 'Later' });

    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, pagePath(home))!;
    expect(row).toMatchObject({ kind: 'page', status: 'changed', title: homeTitle, detail: '/', design: true });
    expect(row.current).toMatch(/^[a-f0-9]{64}$/);
    expect(item(review, pagePath(other))).toMatchObject({ kind: 'page', status: 'changed' });

    const r = await ok(s.restoreVersionItem(saved.id!, review!.revision, row));
    expect(r.entryId).toBeTruthy();
    expect(s.state.pages[home].title).toBe(homeTitle);
    expect(s.state.pages[other].title).toBe('Renamed other');
    expect(s.state.site.description).toBe('Later');
    expect(s.historyInfo().undoLabel).toBe(`Restore “${homeTitle}” from “V1”`);
    // Undo is the way back, as for any edit: no version of the work before is saved.
    expect(names(s)).toEqual(['V1']);
    await ok(s.undo());
    expect(s.state.pages[home].title).toBe('Redesigned home');
    expect(s.state.pages[other].title).toBe('Renamed other');
  });

  both('brings back a deleted page under its own ID, and never offers one the version doesn’t have', async () => {
    const { s } = await make();
    await edit(s, 'Add services', { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' });
    const saved = await ok(s.saveVersion('With services'));
    await edit(s, 'Remove services', { type: 'page.remove', pageId: 'pg_services' });
    await edit(s, 'Add later', { type: 'page.create', pageId: 'pg_later', title: 'Later page', route: '/later/' });

    const { review } = await ok(s.reviewVersion(saved.id!));
    expect(review!.pages).toMatchObject({ back: ['Services'], gone: ['Later page'] });
    expect(item(review, pagePath('pg_later'))).toBeUndefined();
    const row = item(review, pagePath('pg_services'))!;
    expect(row).toMatchObject({ kind: 'page', status: 'back', current: null, title: 'Services', detail: '/services/' });

    await ok(s.restoreVersionItem(saved.id!, review!.revision, row));
    expect(s.state.pages.pg_services.route).toBe('/services/');
    expect(s.state.site.pageOrder).toContain('pg_services');
    expect(s.state.pages.pg_later).toBeDefined();
    await ok(s.undo());
    expect(s.state.pages.pg_services).toBeUndefined();
    expect(s.state.site.pageOrder).not.toContain('pg_services');
  });

  both('refuses a deleted page whose address another page has taken since, changing nothing', async () => {
    const { s } = await make();
    await edit(s, 'Add services', { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' });
    const saved = await ok(s.saveVersion('With services'));
    await edit(s, 'Remove services', { type: 'page.remove', pageId: 'pg_services' });
    await edit(s, 'Add offers', { type: 'page.create', pageId: 'pg_offers', title: 'Offers', route: '/services/' });
    const { review } = await ok(s.reviewVersion(saved.id!));
    const r = await s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath('pg_services'))!);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^“Services” can’t be restored on its own: .*\/services\//) });
    expect(r.stale).toBeUndefined();
    expect(s.state.pages.pg_services).toBeUndefined();
    expect(s.historyInfo().undoLabel).toBe('Add offers');
  });

  both('refuses a deleted translation whose language another version of its page has taken since', async () => {
    const { s } = await make();
    const home = s.state.site.homePageId;
    await edit(
      s,
      'Spanish',
      { type: 'page.create', pageId: 'pg_inicio', title: 'Inicio', route: '/inicio/', language: 'es' },
      { type: 'page.update', pageId: 'pg_inicio', linkTranslationTo: home },
      { type: 'page.create', pageId: 'pg_accueil', title: 'Accueil', route: '/accueil/', language: 'fr' },
      { type: 'page.update', pageId: 'pg_accueil', linkTranslationTo: home }
    );
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Remove Spanish', { type: 'page.remove', pageId: 'pg_inicio' });
    await edit(
      s,
      'Spanish again',
      { type: 'page.create', pageId: 'pg_portada', title: 'Portada', route: '/portada/', language: 'es' },
      { type: 'page.update', pageId: 'pg_portada', linkTranslationTo: home }
    );
    // The group outlives the removal, its French version still with its Home.
    expect(s.state.pages.pg_portada.translationGroup).toBe(s.state.pages.pg_accueil.translationGroup);
    const { review } = await ok(s.reviewVersion(saved.id!));
    const r = await s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath('pg_inicio'))!);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^“Inicio” can’t be restored on its own: /) });
    expect(s.state.pages.pg_inicio).toBeUndefined();
    expect(s.historyInfo().undoLabel).toBe('Spanish again');
  });

  both('puts back one entry in Content mode, where a page keeps its design', async () => {
    const { s } = await make();
    const home = s.state.site.homePageId;
    await edit(
      s,
      'Posts',
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kept', title: 'Kept post', publishedAt: '2026-11-01', body: ['One.'] }
    );
    const saved = await ok(s.saveVersion('V1'));
    await edit(
      s,
      'Later',
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_kept', title: 'Rewritten post', body: ['Rewritten.'] },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_after', title: 'After V1', publishedAt: '2026-11-02', body: ['Two.'] },
      { type: 'page.update', pageId: home, title: 'Redesigned home' }
    );
    expect((await s.setEditingMode('content')).ok).toBe(true);

    const { review } = await ok(s.reviewVersion(saved.id!));
    expect(item(review, entryPath('posts', 'en_after'))).toBeUndefined();
    const row = item(review, entryPath('posts', 'en_kept'))!;
    expect(row).toMatchObject({ kind: 'entry', status: 'changed', title: 'Kept post', design: false });
    expect(row.problem).toBeUndefined();
    const page = await s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath(home))!);
    expect(page).toMatchObject({ ok: false, message: expect.stringMatching(/brings back its design too\. Content mode protects/) });
    expect(s.state.pages[home].title).toBe('Redesigned home');

    await ok(s.restoreVersionItem(saved.id!, review!.revision, row));
    expect(s.state.collections.posts.entries.en_kept.title).toBe('Kept post');
    expect(s.state.collections.posts.entries.en_after).toBeDefined();
    expect(s.state.pages[home].title).toBe('Redesigned home');
    // A content step: Content mode lets its Undo through.
    await ok(s.undo());
    expect(s.state.collections.posts.entries.en_kept.title).toBe('Rewritten post');
  });

  both('brings back a deleted entry into its collection’s own order, and not into a collection removed since', async () => {
    const { s } = await make();
    await edit(
      s,
      'Collections',
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_posta', title: 'Post A', publishedAt: '2026-11-01', body: ['A.'] },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_postb', title: 'Post B', publishedAt: '2026-11-02', body: ['B.'] },
      { type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_postb', 'en_posta'] },
      { type: 'collection.create', collectionId: 'news', name: 'News' } as EditOperation,
      { type: 'entry.create', collectionId: 'news', entryId: 'en_news', title: 'News post', publishedAt: '2026-11-03', body: ['N.'] }
    );
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Remove A', { type: 'entry.remove', collectionId: 'posts', entryId: 'en_posta' });
    await edit(s, 'Remove news', { type: 'collection.remove', collectionId: 'news' });
    expect(s.state.collections.posts.settings.entryOrder).toEqual(['en_postb']);

    const { review } = await ok(s.reviewVersion(saved.id!));
    const a = item(review, entryPath('posts', 'en_posta'))!;
    expect(a).toMatchObject({ kind: 'entry', status: 'back', current: null });
    expect(a.problem).toBeUndefined();
    const news = item(review, entryPath('news', 'en_news'))!;
    expect(news).toMatchObject({ status: 'back', problem: expect.stringMatching(/“News”, is no longer in the site/) });

    const refused = await s.restoreVersionItem(saved.id!, review!.revision, news);
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/^“News post” can’t be restored on its own\./) });
    await ok(s.restoreVersionItem(saved.id!, review!.revision, a));
    expect(s.state.collections.posts.entries.en_posta.title).toBe('Post A');
    expect(s.state.collections.posts.settings.entryOrder).toEqual(['en_postb', 'en_posta']);
    expect(s.state.collections.news).toBeUndefined();
  });

  both('refuses as stale an item changed since the review, in the editor or on disk, and while the AI works', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Rename home', { type: 'page.update', pageId: home, title: 'Second title' });
    const first = await ok(s.reviewVersion(saved.id!));
    await edit(s, 'Rename again', { type: 'page.update', pageId: home, title: 'Third title' });
    expect(await s.restoreVersionItem(saved.id!, first.review!.revision, item(first.review, pagePath(home))!)).toMatchObject({
      ok: false,
      stale: true
    });

    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, pagePath(home))!;
    // What the review saw there is not what is there.
    expect(await s.restoreVersionItem(saved.id!, review!.revision, { path: row.path, current: 'a'.repeat(64) })).toMatchObject({
      ok: false,
      stale: true
    });
    expect(await s.beginRun('run_items')).toBeNull();
    expect(await s.restoreVersionItem(saved.id!, review!.revision, row)).toMatchObject({ ok: false, message: expect.stringMatching(/AI/) });
    await s.abortRun();
    // Changed on disk, and not loaded yet.
    const file = join(dir, row.path);
    writeFileSync(file, readFileSync(file, 'utf8').replace('Third title', 'Edited outside'));
    expect(await s.restoreVersionItem(saved.id!, s.revision, row)).toMatchObject({ ok: false, stale: true });
    expect(s.state.pages[home].title).not.toBe(row.title);
    expect(readFileSync(file, 'utf8')).toContain('Edited outside');
  });

  both('puts back a media file missing now, and one there now only once agreed, keeping that one in a version first', async () => {
    const { dir, s } = await make();
    const a = picture(dir, 'photo');
    await edit(s, 'Import photo', { type: 'asset.add', asset: { id: 'a_photo', ...a.asset } });
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Describe', { type: 'site.update', description: 'Later' });
    rmSync(join(dir, a.files[1]));
    writeFileSync(join(dir, a.files[2]), 'edited elsewhere');

    const { review } = await ok(s.reviewVersion(saved.id!));
    const missing = item(review, a.files[1])!;
    const name = (f: string) => f.slice(f.lastIndexOf('/') + 1);
    expect(missing).toMatchObject({ kind: 'media', status: 'back', current: null, title: name(a.files[1]), detail: ASSETS, design: false });
    const changed = item(review, a.files[2])!;
    expect(changed).toMatchObject({ kind: 'media', status: 'changed', current: sha(Buffer.from('edited elsewhere')) });

    const heard: string[][] = [];
    s.on('changed', (e: { changedFiles: string[] }) => heard.push(e.changedFiles));
    const r = await ok(s.restoreVersionItem(saved.id!, review!.revision, missing));
    expect(r.backup).toBeUndefined();
    expect(readFileSync(join(dir, a.files[1])).equals(a.bytes[1])).toBe(true);
    expect(heard).toContainEqual([a.files[1]]);
    expect(s.state.site.description).toBe('Later');
    expect(readFileSync(join(dir, a.files[2]), 'utf8')).toBe('edited elsewhere');
    expect(names(s)).toEqual(['V1']);

    // A file there now is replaced only once the author agrees.
    expect(await s.restoreVersionItem(saved.id!, review!.revision, changed)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/confirm replacing it first/)
    });
    const done = await ok(s.restoreVersionItem(saved.id!, review!.revision, { ...changed, replace: true }));
    expect(readFileSync(join(dir, a.files[2])).equals(a.bytes[2])).toBe(true);
    expect(done.backup?.name).toBe(`Before restoring “${name(a.files[2])}”`);
    expect(names(s)).toEqual([done.backup!.name, 'V1']);
    // The version kept first has the file it replaced, and puts that back on its own in turn.
    const back = await ok(s.reviewVersion(done.backup!.id));
    const row = item(back.review, a.files[2])!;
    expect(row).toMatchObject({ status: 'changed', current: sha(a.bytes[2]) });
    await ok(s.restoreVersionItem(done.backup!.id, back.review!.revision, { ...row, replace: true }));
    expect(readFileSync(join(dir, a.files[2]), 'utf8')).toBe('edited elsewhere');
  });

  both('refuses a file missing when the version was saved, and one changed again since the review', async () => {
    const { dir, s } = await make();
    const a = picture(dir, 'photo');
    await edit(s, 'Import photo', { type: 'asset.add', asset: { id: 'a_photo', ...a.asset } });
    rmSync(join(dir, a.files[1]));
    const saved = await ok(s.saveVersion('V1'));
    expect(saved.missing).toEqual([a.files[1]]);
    expect(await s.restoreVersionItem(saved.id!, s.revision, { path: a.files[1], current: null })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/was missing from the project folder when “V1” was saved, so it can’t be restored from it\.$/)
    });

    writeFileSync(join(dir, a.files[0]), 'B');
    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, a.files[0])!;
    expect(row.current).toBe(sha('B'));
    writeFileSync(join(dir, a.files[0]), 'C');
    expect(await s.restoreVersionItem(saved.id!, review!.revision, { ...row, replace: true })).toMatchObject({ ok: false, stale: true });
    expect(readFileSync(join(dir, a.files[0]), 'utf8')).toBe('C');
    expect(names(s)).toEqual(['V1']);
  });

  both('keeps a file the design names from being replaced in Content mode', async () => {
    const { dir, s } = await make();
    mkdirSync(join(dir, 'static/brand'), { recursive: true });
    writeFileSync(join(dir, 'static/brand/mark.svg'), '<svg>saved</svg>');
    await edit(s, 'Describe', { type: 'site.update', description: 'Our mark lives at /brand/mark.svg' });
    const saved = await ok(s.saveVersion('V1'));
    writeFileSync(join(dir, 'static/brand/mark.svg'), '<svg>new</svg>');
    expect((await s.setEditingMode('content')).ok).toBe(true);
    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, 'static/brand/mark.svg')!;
    expect(row).toMatchObject({ kind: 'media', status: 'changed', design: true, detail: 'static/brand' });
    expect(await s.restoreVersionItem(saved.id!, review!.revision, { ...row, replace: true })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changes the site’s design\. Content mode protects/)
    });
    expect(readFileSync(join(dir, 'static/brand/mark.svg'), 'utf8')).toBe('<svg>new</svg>');
    // Missing now, putting it back changes the design all the same.
    rmSync(join(dir, 'static/brand/mark.svg'));
    const again = await ok(s.reviewVersion(saved.id!));
    const gone = item(again.review, 'static/brand/mark.svg')!;
    expect(gone).toMatchObject({ status: 'back', current: null, design: true });
    expect(await s.restoreVersionItem(saved.id!, again.review!.revision, gone)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changes the site’s design\. Content mode protects/)
    });
  });

  both('takes back the address a page left, kept working for it since, when it goes back there', async () => {
    const { s } = await make();
    await edit(s, 'Pricing', { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' });
    const saved = await ok(s.saveVersion('V1'));
    await edit(
      s,
      'Move pricing',
      { type: 'page.update', pageId: 'pg_pricing', route: '/plans/' },
      { type: 'redirect.add', from: '/pricing/', pageId: 'pg_pricing' }
    );
    const { review } = await ok(s.reviewVersion(saved.id!));
    await ok(s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath('pg_pricing'))!));
    expect(s.state.pages.pg_pricing.route).toBe('/pricing/');
    expect((s.state.site.redirects ?? []).map((r) => r.from)).not.toContain('/pricing/');
  });

  both('takes over an old address kept at a draft’s own when it goes back to being published there', async () => {
    const { s } = await make();
    await edit(s, 'Pricing', { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' });
    const saved = await ok(s.saveVersion('V1'));
    // A draft now, at an address that still sends visitors on, as a draft leaves it.
    await edit(s, 'Draft pricing', { type: 'page.update', pageId: 'pg_pricing', route: '/plans/', draft: true });
    await edit(s, 'Keep pricing working', { type: 'redirect.add', from: '/pricing/', to: '/' });
    await edit(s, 'Pricing again', { type: 'page.update', pageId: 'pg_pricing', route: '/pricing/' });
    expect((s.state.site.redirects ?? []).map((r) => r.from)).toContain('/pricing/');
    const { review } = await ok(s.reviewVersion(saved.id!));
    await ok(s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath('pg_pricing'))!));
    expect(s.state.pages.pg_pricing.draft).toBeUndefined();
    expect((s.state.site.redirects ?? []).map((r) => r.from)).not.toContain('/pricing/');
  });

  both('refuses an edit made outside the app and not loaded yet, even one that already holds the version’s page', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const file = join(dir, pagePath(home));
    const saved = await ok(s.saveVersion('V1'));
    const was = readFileSync(file, 'utf8');
    await edit(s, 'Rename home', { type: 'page.update', pageId: home, title: 'Second title' });
    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, pagePath(home))!;
    // What the restore would write, there already: put there outside the app, and the editor still shows the edit.
    writeFileSync(file, was);
    expect(await s.restoreVersionItem(saved.id!, review!.revision, row)).toMatchObject({
      ok: false,
      stale: true,
      message: expect.stringMatching(/changed outside the app/)
    });
    expect(s.historyInfo().undoLabel).toBe('Rename home');
  });

  both('still offers its pages and files one at a time when the whole version can’t go back', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const a = picture(dir, 'photo');
    await edit(s, 'Import photo', { type: 'asset.add', asset: { id: 'a_photo', ...a.asset } });
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Rename home', { type: 'page.update', pageId: home, title: 'Second title' });
    // A folder where one of its files was: the whole version can't put that back, but the rest can go on its own.
    rmSync(join(dir, a.files[1]));
    mkdirSync(join(dir, a.files[1]));
    writeFileSync(join(dir, a.files[2]), 'edited elsewhere');
    const { review } = await ok(s.reviewVersion(saved.id!));
    expect(review!.problem).toMatch(/is not a file/);
    expect(review!.restorable.map((i) => i.path)).toEqual([pagePath(home), a.files[2]]);
    await ok(s.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath(home))!));
    expect(s.state.pages[home].title).not.toBe('Second title');
  });

  both('replaces nothing when the file changed while it was being kept, even back to what the review saw', async () => {
    const { dir, s } = await make();
    const a = picture(dir, 'photo');
    await edit(s, 'Import photo', { type: 'asset.add', asset: { id: 'a_photo', ...a.asset } });
    const saved = await ok(s.saveVersion('V1'));
    const file = join(dir, a.files[2]);
    writeFileSync(file, 'B');
    const { review } = await ok(s.reviewVersion(saved.id!));
    const row = item(review, a.files[2])!;
    // C while the site is kept first, then B again before the write: the copy kept would be C, and B lost.
    const host = s as unknown as { captureAuto: (...args: unknown[]) => Promise<SavedVersion> };
    const capture = host.captureAuto.bind(s);
    host.captureAuto = async (...args) => {
      writeFileSync(file, 'C');
      const kept = await capture(...args);
      writeFileSync(file, 'B');
      return kept;
    };
    expect(await s.restoreVersionItem(saved.id!, review!.revision, { ...row, replace: true })).toMatchObject({ ok: false, stale: true });
    expect(readFileSync(file, 'utf8')).toBe('B');
    expect(names(s)).toEqual(['V1']);
  });

  it('refuses every item in a project open read-only', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const saved = await ok(s.saveVersion('V1'));
    await edit(s, 'Rename home', { type: 'page.update', pageId: home, title: 'Second title' });
    await s.close();
    const ro = await ProjectSession.openReadOnly(dir, { reason: 'Open elsewhere.', canUnlock: false });
    open.push(ro);
    const { review } = await ok(ro.reviewVersion(saved.id!));
    expect(await ro.restoreVersionItem(saved.id!, review!.revision, item(review, pagePath(home))!)).toMatchObject({
      ok: false,
      message: 'Open elsewhere.'
    });
  });
});
