/**
 * #4563: a folder dropped on the window, or handed to the app, that is neither a project nor a website is looked
 * through for the projects and plain static websites inside it, within limits, and says when only part of it was.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverSites } from '../../src/main/site-discovery';

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-discover-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const project = (dir: string, name: string) => {
  mkdirSync(join(dir, 'siteorigin', 'pages'), { recursive: true });
  writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name }));
  return dir;
};
const website = (dir: string, title?: string) => {
  mkdirSync(join(dir, 'about'), { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    `<!doctype html><html><head>${title ? `<title>${title}</title>` : ''}</head><body>Hi</body></html>`
  );
  writeFileSync(join(dir, 'about', 'index.html'), '<!doctype html><title>About</title>');
  return dir;
};

describe('discoverSites', () => {
  it('finds the projects and websites inside a folder, nearest first, without looking inside them', async () => {
    const root = tmp();
    const cafe = project(join(root, 'cafe'), 'Cafe');
    const bakery = website(join(root, 'clients', 'bakery'), 'The Bakery');
    const plain = website(join(root, 'clients', 'plain'));
    // A project inside a project's folder is part of it, not a site of its own.
    project(join(cafe, 'old'), 'Old copy');
    mkdirSync(join(root, 'notes'));
    const r = await discoverSites(root);
    expect(r).toEqual({
      folder: root,
      found: [
        { kind: 'project', dir: cafe, name: 'Cafe' },
        { kind: 'website', dir: plain, name: 'plain' },
        { kind: 'website', dir: bakery, name: 'The Bakery' }
      ],
      partial: false
    });
  });

  it('never offers a website SiteOrigin Builder exported, nor its sections', async () => {
    const root = tmp();
    const exported = website(join(root, 'build'), 'Exported');
    mkdirSync(join(exported, '_app'));
    expect(await discoverSites(root)).toEqual({ folder: root, found: [], partial: false });
  });

  it('passes over hidden folders and installed packages', async () => {
    const root = tmp();
    website(join(root, '.cache', 'site'));
    website(join(root, 'node_modules', 'pkg'));
    expect((await discoverSites(root)).found).toEqual([]);
  });

  it('says only part was looked through when the folders run deeper than it looks', async () => {
    const root = tmp();
    const deep = website(join(root, 'a', 'b', 'c', 'd'));
    expect(await discoverSites(root, { limits: { depth: 3 } })).toEqual({ folder: root, found: [], partial: true });
    expect(await discoverSites(root, { limits: { depth: 4 } })).toEqual({
      folder: root,
      found: [{ kind: 'website', dir: deep, name: 'd' }],
      partial: false
    });
  });

  it('says only part was looked through when it stops at its limit of folders, entries or time', async () => {
    const root = tmp();
    for (const n of ['a', 'b', 'c', 'd']) project(join(root, n, 'site'), n.toUpperCase());
    const byFolders = await discoverSites(root, { limits: { folders: 3 } });
    expect(byFolders.partial).toBe(true);
    expect(byFolders.found.length).toBeLessThan(4);
    const byEntries = await discoverSites(root, { limits: { entries: 2 } });
    expect(byEntries.partial).toBe(true);
    let t = 0;
    const byTime = await discoverSites(root, { limits: { ms: 10 }, now: () => (t += 4) });
    expect(byTime.partial).toBe(true);
    expect(byTime.found.length).toBeLessThan(4);
    expect((await discoverSites(root)).found.map((s) => s.name)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('stops at its limit of sites and says there may be more', async () => {
    const root = tmp();
    for (const n of ['a', 'b', 'c']) website(join(root, n));
    expect(await discoverSites(root, { limits: { sites: 2 } })).toMatchObject({ found: [{ name: 'a' }, { name: 'b' }], partial: true });
  });

  it('follows a linked folder once, and never round a loop of links', async () => {
    const root = tmp();
    const cafe = project(join(root, 'cafe'), 'Cafe');
    symlinkSync(cafe, join(root, 'cafe-link'));
    symlinkSync(root, join(root, 'loop'));
    // A link out of the folder dropped is never followed: what is offered is always inside it.
    symlinkSync(project(join(tmp(), 'elsewhere'), 'Elsewhere'), join(root, 'elsewhere-link'));
    expect(await discoverSites(root)).toEqual({ folder: root, found: [{ kind: 'project', dir: cafe, name: 'Cafe' }], partial: false });
  });

  it('names a project whose manifest is too large to read for its name by its folder, never reading it', async () => {
    const root = tmp();
    const big = project(join(root, 'big'), 'Big');
    writeFileSync(join(big, 'siteorigin.project.json'), `{"name":"Big","pad":"${'x'.repeat(5 * 1024 * 1024)}"}`);
    expect((await discoverSites(root)).found).toEqual([{ kind: 'project', dir: big, name: 'big' }]);
  });

  it('offers a linked site where it is, and counts a link back at the deepest level as nothing left unread', async () => {
    const root = tmp();
    const real = website(join(root, 'z-site'), 'Zed');
    symlinkSync(real, join(root, 'a-link'));
    expect((await discoverSites(root)).found).toEqual([{ kind: 'website', dir: real, name: 'Zed' }]);
    const deep = tmp();
    mkdirSync(join(deep, 'a', 'b', 'c'), { recursive: true });
    symlinkSync(deep, join(deep, 'a', 'b', 'c', 'up'));
    expect(await discoverSites(deep)).toEqual({ folder: deep, found: [], partial: false });
    // A link there to a folder of the root's never looked in is something left unread.
    mkdirSync(join(deep, '.kept', 'site'), { recursive: true });
    symlinkSync(join(deep, '.kept', 'site'), join(deep, 'a', 'b', 'c', 'kept'));
    expect(await discoverSites(deep)).toEqual({ folder: deep, found: [], partial: true });
  });

  it('never looks past its limit of folders, and never offers a section of an export whose _app is past the entries read', async () => {
    const root = tmp();
    for (let i = 0; i < 6; i++) mkdirSync(join(root, `f${i}`, 'inner'), { recursive: true });
    expect(await discoverSites(root, { limits: { folders: 3 } })).toEqual({ folder: root, found: [], partial: true });
    const exported = tmp();
    const build = website(join(exported, 'build'), 'Built');
    for (let i = 0; i < 4; i++) writeFileSync(join(build, `a${i}.html`), 'x');
    mkdirSync(join(build, '_app'));
    expect((await discoverSites(exported)).found).toEqual([]);
    // However few of its entries are read, its home page and _app are asked of it, and its sections never offered.
    for (const entries of [2, 3, 4, 5]) expect((await discoverSites(exported, { limits: { entries } })).found, `${entries}`).toEqual([]);
  });

  it('throws when the folder given cannot be read, and finds nothing once called off', async () => {
    await expect(discoverSites(join(tmp(), 'gone'))).rejects.toMatchObject({ code: 'ENOENT' });
    const root = tmp();
    website(join(root, 'site'));
    const abort = new AbortController();
    abort.abort();
    expect(await discoverSites(root, { signal: abort.signal })).toEqual({ folder: root, found: [], partial: true });
  });
});
