// Where a project's files written by hand can be (src/main/project/authored-files.ts): found as a snapshot's listing
// finds them (listSnapshotFiles), looking only at the top-level files named and in src/ and static/.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { projectFilesIn } from '../../src/main/project/authored-files';
import { listSnapshotFiles } from '../../src/main/project/snapshot-inventory';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const TOP = new Set(['package.json', 'vite.config.js', 'svelte.config.js', '_headers', 'vercel.json']);

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'authored-files-'));
  dirs.push(root);
  for (const [path, body] of Object.entries(files)) {
    // A path ending in a slash is a folder.
    mkdirSync(path.endsWith('/') ? join(root, path) : dirname(join(root, path)), { recursive: true });
    if (path.endsWith('/')) continue;
    writeFileSync(join(root, path), body);
  }
  return root;
}

/** What the snapshot's listing takes of the same places. */
const snapshotTakes = async (root: string) =>
  (await listSnapshotFiles(root))
    .map((f) => f.path)
    .filter((p) => TOP.has(p) || p.startsWith('src/') || p.startsWith('static/'))
    .sort();

describe('the files a project can have written by hand (projectFilesIn)', () => {
  it('finds what a snapshot takes in the same places, and nothing it leaves out', async () => {
    const root = project({
      'package.json': '{}',
      'vite.config.js': '',
      'jsconfig.json': '{}',
      _headers: '/*\n',
      'README.md': 'not named',
      'siteorigin/pages/home.json': '{}',
      'scripts/sync-sources.mjs': '',
      'src/routes/+page.svelte': '<h1>Home</h1>',
      'src/routes/blog/first-post/+page.svelte': '<p>Post</p>',
      'src/routes/blog/first-post/+page.server.js': 'export const load = () => ({});',
      'src/lib/shop/prices.js': 'export const SALE = 0.2;',
      'src/lib/build/helper.js': 'deeper than the top, build is a folder like any other',
      'src/.env': 'SECRET=1',
      'src/.DS_Store': '',
      'src/routes/notes.tmp': '',
      'src/node_modules/pkg/index.js': '',
      'src/.svelte-kit/generated.js': '',
      'src/vendor/lib/.git': 'gitdir: ../../.git/modules/lib',
      'src/vendor/lib/index.js': 'another repository',
      'src/vendor/other/.GIT/config': '',
      'src/vendor/other/a.js': 'another repository, by a folder named in capitals',
      'static/robots.txt': 'User-agent: *',
      'static/opening-hours.txt': 'Mon to Sat',
      'static/assets/photo-1a2b3c4d.jpg': 'jpeg',
      'static/assets/brochure.pdf': 'pdf',
      'static/assets/client.pem': 'private key',
      'static/mirror.git/HEAD': 'ref: refs/heads/main\n',
      'static/mirror.git/objects/': '',
      'static/mirror.git/refs/': '',
      'static/mirror.git/description': 'a bare repository',
      'static/not-bare/HEAD': 'just a file named HEAD',
      'static/not-bare/objects/': '',
      'static/not-bare/refs/': '',
      'static/not-bare/page.txt': 'a HEAD that names no branch or commit, so no repository',
      'static/foo.tmp/manual.txt': 'a folder named as clutter is a folder still',
      'static/café/menu.txt': 'composed',
      'static/café-2/menu.txt': 'decomposed'
    });
    // Links are no files of the website, whatever they lead to.
    symlinkSync(join(root, 'static/opening-hours.txt'), join(root, 'static/hours-link.txt'));
    symlinkSync(join(root, 'src/lib'), join(root, 'src/lib-link'));
    symlinkSync(join(root, 'static/robots.txt'), join(root, 'svelte.config.js'));
    const { paths, seen } = await projectFilesIn(root, TOP, () => true);
    const expected = await snapshotTakes(root);
    expect([...paths].sort()).toEqual(expected);
    expect(seen).toBe(expected.length);
    // What that is, so a listing both find nothing in can't pass.
    expect(expected).toEqual(
      expect.arrayContaining([
        '_headers',
        'package.json',
        'vite.config.js',
        'src/lib/build/helper.js',
        'src/routes/blog/first-post/+page.server.js',
        'static/foo.tmp/manual.txt',
        'static/not-bare/page.txt',
        'static/assets/brochure.pdf'
      ])
    );
    for (const out of [
      'jsconfig.json',
      'README.md',
      'svelte.config.js',
      'src/.env',
      'src/.DS_Store',
      'src/routes/notes.tmp',
      'src/vendor/lib/index.js',
      'src/vendor/other/a.js',
      'static/assets/client.pem',
      'static/mirror.git/description',
      'static/hours-link.txt'
    ])
      expect(paths, out).not.toContain(out);
  });

  it('asks only of what a snapshot takes, and leaves out a pruned folder', async () => {
    const root = project({ 'package.json': '{}', 'src/lib/custom/card.svelte': '', 'src/lib/own.js': '', 'static/a.txt': '' });
    const asked: string[] = [];
    const found = await projectFilesIn(
      root,
      TOP,
      (p) => (asked.push(p), p !== 'static/a.txt'),
      (dir) => dir === 'src/lib/custom'
    );
    expect(found.paths.sort()).toEqual(['package.json', 'src/lib/own.js']);
    expect(asked.sort()).toEqual(['package.json', 'src/lib/own.js', 'static/a.txt']);
    expect(found.seen).toBe(3);
  });
});
