/**
 * The record of website folders this app exported, and the in-place update of one (#2300): what an update may
 * replace or remove, and what stops it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySiteFolderUpdate, exportFolderName, hashSiteFiles, planSiteFolderUpdate, recordSiteFolder, recordedSiteFolder } from '../../src/main/site-folder-update';
import { StaticPreviews } from '../../src/main/static-preview';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-folder-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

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
  const build = tree(files);
  const site = tree(files);
  await recordSiteFolder(userData, site, 'pr_1', await hashSiteFiles(build));
  return site;
}

describe('a recorded website folder', () => {
  it('is recognised for its own project only, and not once it is made again at the same path', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    expect(await recordedSiteFolder(userData, site, 'pr_1')).not.toBeNull();
    expect(await recordedSiteFolder(userData, site, 'pr_2')).toBeNull();
    rmSync(site, { recursive: true });
    mkdirSync(site);
    expect(await recordedSiteFolder(userData, site, 'pr_1')).toBeNull();
  });

  it('is refused when a link or a file stands on the way to a path the website writes', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'index.html': 'home' });
    const elsewhere = temp('elsewhere');
    symlinkSync(elsewhere, join(site, 'blog'), 'dir');
    writeFileSync(join(site, 'about'), 'a file where a folder goes');
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, new Map([['index.html', 'x'], ['blog/index.html', 'y'], ['about/index.html', 'z']]));
    expect(plan.conflicts).toEqual(['about', 'blog']);
  });

  it('is updated again cleanly after an update that stopped part way', async () => {
    const userData = temp('userdata');
    const a = { 'index.html': 'home A', 'old/index.html': 'old A' };
    const site = await exported(userData, a);
    // B: an update recorded as pending, which wrote only index.html before the app went away.
    const b = tree({ 'index.html': 'home B' });
    const bFiles = await hashSiteFiles(b);
    const recordA = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const pending: Record<string, string[]> = { ...recordA.files };
    for (const [p, h] of bFiles) pending[p] = [...(pending[p] ?? []), h];
    await recordSiteFolder(userData, site, 'pr_1', pending);
    writeFileSync(join(site, 'index.html'), 'home B');

    const c = tree({ 'index.html': 'home C', 'new/index.html': 'new C' });
    const cFiles = await hashSiteFiles(c);
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, cFiles);
    expect(plan).toEqual({ conflicts: [], remove: ['old/index.html'], kept: [] });
    await applySiteFolderUpdate(userData, 'pr_1', c, site, record, cFiles, plan);
    expect(readFileSync(join(site, 'index.html'), 'utf8')).toBe('home C');
    expect(readFileSync(join(site, 'new/index.html'), 'utf8')).toBe('new C');
    expect(existsSync(join(site, 'old'))).toBe(false);
    expect(Object.keys((await recordedSiteFolder(userData, site, 'pr_1'))!.files).sort()).toEqual(['index.html', 'new/index.html']);
  });

  it('never removes as stale a file the website now writes under another case', async () => {
    const userData = temp('userdata');
    const site = await exported(userData, { 'About.html': 'about' });
    const next = tree({ 'about.html': 'about, renamed' });
    const record = (await recordedSiteFolder(userData, site, 'pr_1'))!;
    const plan = await planSiteFolderUpdate(site, record, await hashSiteFiles(next));
    expect(plan.remove).toEqual([]);
  });
});

describe('export folder names', () => {
  it('are the base name and its numbered copies', () => {
    expect(exportFolderName('bookshop-site', 'bookshop-site')).toBe(true);
    expect(exportFolderName('Bookshop-Site-3', 'bookshop-site')).toBe(true);
    expect(exportFolderName('bookshop-site-old', 'bookshop-site')).toBe(false);
    expect(exportFolderName('bookshop-site-0', 'bookshop-site')).toBe(false);
    expect(exportFolderName('documents', 'bookshop-site')).toBe(false);
  });
});

describe('the preview of a website folder', () => {
  it('never serves a Git repository kept in it', async () => {
    const site = tree({ 'index.html': 'home', '.git/config': '[core]', '.well-known/security.txt': 'contact' });
    const previews = new StaticPreviews();
    try {
      const url = await previews.serve(site);
      expect((await fetch(new URL('/.git/config', url))).status).toBe(404);
      expect((await fetch(new URL('/.GIT/config', url))).status).toBe(404);
      expect(await (await fetch(new URL('/.well-known/security.txt', url))).text()).toBe('contact');
    } finally {
      previews.stopAll();
    }
  });
});
