/**
 * The record of website folders this app exported, and the in-place update of one (#2300): what an update may
 * replace or remove, and what stops it.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  statSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  promises as fsp
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applySiteFolderUpdate,
  exportFolderName,
  folderIdentity,
  hashSiteFiles,
  namesList,
  planSiteFolderUpdate,
  prepareSiteFolderUpdate,
  recordSiteFolder,
  recordedSiteFolder
} from '../../src/main/site-folder-update';
import { StaticPreviews } from '../../src/main/static-preview';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-folder-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A folder holding `files`, by forward-slash path. */
function tree(files: Record<string, string>, at = temp('tree')) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(at, p, '..'), { recursive: true });
    writeFileSync(join(at, p), text);
  }
  return at;
}

/** A website folder exported from `files`, recorded as project `pr_1`'s. */
async function exported(userData: string, files: Record<string, string>) {
  const site = tree(files);
  await recordSiteFolder(userData, site, 'pr_1', (await hashSiteFiles(tree(files))).files);
  return site;
}

/** Update `site` to the website `files`, as an export does, failing when anything stops it. */
async function update(userData: string, site: string, files: Record<string, string>) {
  const build = tree(files);
  const next = (await hashSiteFiles(build)).files;
  const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
  const plan = await planSiteFolderUpdate(site, record, next);
  const id = (await folderIdentity(site))!;
  await prepareSiteFolderUpdate(userData, 'pr_1', site, id, record, next, plan);
  return { plan, done: plan.conflicts.length ? null : await applySiteFolderUpdate(userData, 'pr_1', build, site, id, record, next, plan) };
}

const contents = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [
        join(e.parentPath, e.name)
          .slice(dir.length + 1)
          .split('\\')
          .join('/'),
        readFileSync(join(e.parentPath, e.name), 'utf8')
      ])
      .sort()
  );

describe('a recorded website folder', () => {
  it('is recognised for its own project only, renamed or not, and not once it is made again at the same path', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    expect(await recordedSiteFolder(userData, site, 'pr_1')).not.toBeNull();
    expect(await recordedSiteFolder(userData, site, 'pr_2')).toBeNull();
    // Renamed, it is still the folder exported.
    const renamed = `${site}-public`;
    dirs.push(renamed);
    renameSync(site, renamed);
    expect(await recordedSiteFolder(userData, renamed, 'pr_1')).not.toBeNull();
    // A new folder at its old path is not, while the original still exists (so its identity is not reused).
    mkdirSync(site);
    expect(await recordedSiteFolder(userData, site, 'pr_1')).toBeNull();
  });

  it('sets an unreadable record file aside instead of overwriting it', async () => {
    const userData = temp('userdata');
    writeFileSync(join(userData, 'site-exports.json'), '{ not json');
    const site = tree({ 'index.html': 'home' });
    expect(await recordedSiteFolder(userData, site, 'pr_1')).toBeNull();
    await recordSiteFolder(userData, site, 'pr_1', new Map([['index.html', 'h']]));
    const aside = readdirSync(userData).filter((n) => n.startsWith('site-exports.json.unreadable-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(userData, aside[0]), 'utf8')).toBe('{ not json');
    expect(await recordedSiteFolder(userData, site, 'pr_1')).not.toBeNull();
  });

  it('is updated in place: replaced, added and removed files, the author’s own kept', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home A', 'old/index.html': 'old A', 'assets/a.css': 'a' });
    tree({ CNAME: 'example.com', '.git/HEAD': 'main', 'assets/mine.txt': 'mine' }, site);
    const { plan, done } = await update(userData, site, { 'index.html': 'home B', 'new/index.html': 'new B', 'assets/a.css': 'a' });
    expect(plan).toEqual({ conflicts: [], remove: ['old/index.html'], kept: [] });
    expect(done).toBe(true);
    expect(contents(site)).toEqual({
      '.git/HEAD': 'main',
      CNAME: 'example.com',
      'assets/a.css': 'a',
      'assets/mine.txt': 'mine',
      'index.html': 'home B',
      'new/index.html': 'new B'
    });
    expect(existsSync(join(site, 'old'))).toBe(false);
    expect(Object.keys((await recordedSiteFolder(userData, site, 'pr_1'))!.files).sort()).toEqual([
      'assets/a.css',
      'index.html',
      'new/index.html'
    ]);
  });

  it('never takes over a file of the author’s that happens to hold what the website puts there', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    writeFileSync(join(site, 'CNAME'), 'example.com');
    const { plan } = await update(userData, site, { 'index.html': 'home', CNAME: 'example.com' });
    expect(plan.conflicts).toEqual(['CNAME']);
    expect(readFileSync(join(site, 'CNAME'), 'utf8')).toBe('example.com');
  });

  it('is refused when a link, a file of the author’s, or a folder stands on the way to a path the website writes', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    symlinkSync(temp('elsewhere'), join(site, 'blog'), 'dir');
    tree({ 'docs/about': 'a file where a folder goes', 'contact/index.html': 'mine' }, site);
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(
      site,
      record,
      new Map([
        ['index.html', 'x'],
        ['blog/index.html', 'y'],
        ['blog/feed.xml', 'y2'],
        ['docs/about/index.html', 'z'],
        ['contact', 'c']
      ])
    );
    expect(plan.conflicts).toEqual(['blog', 'contact', 'docs/about']);
  });

  it('lets a file it delivered give way to a folder the website now has there', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home', downloads: 'a file' });
    const { plan, done } = await update(userData, site, { 'index.html': 'home', 'downloads/index.html': 'a page' });
    expect(plan.conflicts).toEqual([]);
    expect(done).toBe(true);
    expect(contents(site)).toEqual({ 'index.html': 'home', 'downloads/index.html': 'a page' });
  });

  it('handles a file named like an object property', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    expect((await update(userData, site, { 'index.html': 'home', constructor: 'c', ['__proto__']: 'p' })).done).toBe(true);
    expect(Object.keys((await recordedSiteFolder(userData, site, 'pr_1'))!.files).sort()).toEqual([
      '__proto__',
      'constructor',
      'index.html'
    ]);
    writeFileSync(join(site, 'toString'), 'mine');
    expect((await update(userData, site, { 'index.html': 'home', toString: 't' })).plan.conflicts).toEqual(['toString']);
  });

  it('is updated again cleanly after an update that stopped part way', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home A', 'b.html': 'b A', 'old/index.html': 'old A' });
    // The second file's copy fails: the first was replaced, the rest not, and a stray temporary file is left.
    const copy = fsp.copyFile.bind(fsp);
    let copies = 0;
    vi.spyOn(fsp, 'copyFile').mockImplementation(async (from, to, mode) => {
      if (++copies === 2) {
        writeFileSync(String(to), 'half');
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return copy(from, to, mode);
    });
    await expect(update(userData, site, { 'b.html': 'b B', 'index.html': 'home B' })).rejects.toThrow(/ENOSPC/);
    vi.restoreAllMocks();
    // The record accepts both the old and the new contents of what the update was writing.
    // The record accepts the new contents of the file written, and only the old of the one that was not.
    const pending = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    expect(pending.files['b.html']).toHaveLength(2);
    expect(pending.files['index.html']).toHaveLength(1);
    expect(Object.values(contents(site)).filter((t) => t === 'half')).toEqual([]);

    const { plan, done } = await update(userData, site, { 'b.html': 'b C', 'index.html': 'home C', 'new.html': 'new C' });
    expect(plan.conflicts).toEqual([]);
    expect(done).toBe(true);
    expect(contents(site)).toEqual({ 'b.html': 'b C', 'index.html': 'home C', 'new.html': 'new C' });
    expect((await recordedSiteFolder(userData, site, 'pr_1'))!.files['b.html']).toHaveLength(1);
  });

  it('stops, keeping the file, when one it is about to replace changed after the plan was made', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home A' });
    const build = tree({ 'index.html': 'home B' });
    const next = (await hashSiteFiles(build)).files;
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, next);
    const id = (await folderIdentity(site))!;
    await prepareSiteFolderUpdate(userData, 'pr_1', site, id, record, next, plan);
    writeFileSync(join(site, 'index.html'), 'edited meanwhile');
    await expect(applySiteFolderUpdate(userData, 'pr_1', build, site, id, record, next, plan)).rejects.toMatchObject({
      changedPath: 'index.html'
    });
    expect(readFileSync(join(site, 'index.html'), 'utf8')).toBe('edited meanwhile');
    // A file that appeared meanwhile holding just what the website puts there is someone's all the same.
    writeFileSync(join(site, 'index.html'), 'home A');
    writeFileSync(join(site, 'new.html'), 'new');
    const more = tree({ 'index.html': 'home B', 'new.html': 'new' });
    const moreFiles = (await hashSiteFiles(more)).files;
    await expect(
      applySiteFolderUpdate(userData, 'pr_1', more, site, id, record, moreFiles, { conflicts: [], remove: [], kept: [] })
    ).rejects.toMatchObject({ changedPath: 'new.html' });
  });

  it('delivers a read-only file of the build, keeping it read-only', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    const build = tree({ 'index.html': 'home', 'robots.txt': 'User-agent: *' });
    chmodSync(join(build, 'robots.txt'), 0o444);
    const next = (await hashSiteFiles(build)).files;
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, next);
    const id = (await folderIdentity(site))!;
    await prepareSiteFolderUpdate(userData, 'pr_1', site, id, record, next, plan);
    expect(await applySiteFolderUpdate(userData, 'pr_1', build, site, id, record, next, plan)).toBe(true);
    expect(readFileSync(join(site, 'robots.txt'), 'utf8')).toBe('User-agent: *');
    if (process.platform !== 'win32') expect(statSync(join(site, 'robots.txt')).mode & 0o777).toBe(0o444);
  });

  it('writes nothing into another folder put at its path after the plan was made', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home A' });
    const build = tree({ 'index.html': 'home B', 'new.html': 'new' });
    const next = (await hashSiteFiles(build)).files;
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, next);
    const id = (await folderIdentity(site))!;
    const aside = `${site}-aside`;
    dirs.push(aside);
    renameSync(site, aside);
    mkdirSync(site);
    await expect(prepareSiteFolderUpdate(userData, 'pr_1', site, id, record, next, plan)).rejects.toThrow();
    await expect(applySiteFolderUpdate(userData, 'pr_1', build, site, id, record, next, plan)).rejects.toThrow();
    expect(readdirSync(site)).toEqual([]);
    expect(await recordedSiteFolder(userData, site, 'pr_1')).toBeNull();
  });

  it('never removes as stale a file the website now writes under another case on a disk that folds case', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'About.html': 'about' });
    const folds = existsSync(join(site, 'about.html'));
    const { plan, done } = await update(userData, site, { 'about.html': 'about, renamed' });
    expect(plan.conflicts).toEqual([]);
    expect(done).toBe(true);
    // One file, with the new contents, whichever way the disk treats case.
    expect(Object.values(contents(site))).toEqual(['about, renamed']);
    expect(plan.remove).toEqual(folds ? [] : ['About.html']);
  });

  it('keeps a delivered file edited since that the website no longer has, and forgets it', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home', 'old.html': 'old' });
    writeFileSync(join(site, 'old.html'), 'edited');
    const { plan, done } = await update(userData, site, { 'index.html': 'home' });
    expect(plan).toEqual({ conflicts: [], remove: [], kept: ['old.html'] });
    expect(done).toBe(true);
    expect(readFileSync(join(site, 'old.html'), 'utf8')).toBe('edited');
    expect(Object.keys((await recordedSiteFolder(userData, site, 'pr_1'))!.files)).toEqual(['index.html']);
  });
});

describe('hashing a website build', () => {
  it('lists what is not a regular file apart, and stops when asked', async () => {
    const build = tree({ 'index.html': 'home', 'a/b.html': 'b' });
    symlinkSync(join(build, 'a'), join(build, 'link'), 'dir');
    const { files, others } = await hashSiteFiles(build);
    expect([...files.keys()].sort()).toEqual(['a/b.html', 'index.html']);
    expect(others).toEqual(['link']);
    expect((await hashSiteFiles(build, () => true)).files.size).toBe(0);
  });
});

describe('export folder names', () => {
  it('are the base name and its numbered copies', () => {
    expect(exportFolderName('bookshop-site', 'bookshop-site')).toBe(true);
    expect(exportFolderName('Bookshop-Site-3', 'Bookshop-site')).toBe(true);
    expect(exportFolderName('bookshop-site-12', 'bookshop-site')).toBe(true);
    expect(exportFolderName('bookshop-site-1', 'bookshop-site')).toBe(false);
    expect(exportFolderName('bookshop-site-old', 'bookshop-site')).toBe(false);
    expect(exportFolderName('bookshop-site-0', 'bookshop-site')).toBe(false);
    expect(exportFolderName('documents', 'bookshop-site')).toBe(false);
  });

  it('are listed five at most', () => {
    expect(namesList(['a'])).toBe('a');
    expect(namesList(['a', 'b', 'c'])).toBe('a, b and c');
    expect(namesList(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d, e and 1 more');
  });
});

describe('the preview of a website folder', () => {
  it('never serves a Git repository kept in it, by its name or through a link', async () => {
    const site = tree({
      'index.html': 'home',
      '.git/config': '[core]',
      '.env': 'SECRET=1',
      '.well-known/security.txt': 'contact',
      'x/.GIT/config': 'upper'
    });
    symlinkSync(join(site, '.git'), join(site, 'repo'), 'dir');
    const previews = new StaticPreviews();
    try {
      const url = await previews.serve(site);
      expect((await fetch(new URL('/.git/config', url))).status).toBe(404);
      expect((await fetch(new URL('/x/.GIT/config', url))).status).toBe(404);
      expect((await fetch(new URL('/repo/config', url))).status).toBe(404);
      expect((await fetch(new URL('/.env', url))).status).toBe(404);
      expect(await (await fetch(new URL('/.well-known/security.txt', url))).text()).toBe('contact');
    } finally {
      previews.stopAll();
    }
  });

  it('serves only the files the export delivered when told which', async () => {
    const site = tree({ 'index.html': 'home', 'credentials.json': '{"key":"x"}' });
    const previews = new StaticPreviews();
    try {
      const url = await previews.serve(site, '', new Set(['index.html']));
      expect(await (await fetch(new URL('/', url))).text()).toBe('home');
      expect((await fetch(new URL('/credentials.json', url))).status).toBe(404);
      // A delivered file whose folder kept another spelling on disk is still the website's.
      const other = tree({ 'About/index.html': 'about' });
      const url2 = await previews.serve(other, '', new Set(['about/index.html']));
      expect(await (await fetch(new URL('/About/', url2))).text()).toBe('about');
    } finally {
      previews.stopAll();
    }
  });
});
