/**
 * A cloud drive's (iCloud's) numbered conflict copies of what the app generates (#3438): `node_modules 2`,
 * `.siteorigin/cache 3`, `.siteorigin/lock 2.json`. They are removed from a project open for editing, passed over by the
 * open's look for files left in the cloud only, and left out of every copy of the project's source. A copy of anything
 * of the author's stays where it is.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { conflictCopyOf } from '../../src/runtime/policy';
import { cloudLookArgs, removeConflictCopies } from '../../src/main/runtime/cloud-files';
import { copyProjectSource, sourcePathKept } from '../../src/main/export';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-copies-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A file at each project-relative path, its folders made on the way. */
function files(root: string, paths: string[]) {
  for (const p of paths) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), p);
  }
}

/** Every file under `root`, project-relative, with forward slashes. */
function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(root, p).split(sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

/** The copies the app may remove, each with a file inside when it is a folder. */
const GENERATED_COPIES = [
  'node_modules 2/vite/package.json',
  'node_modules 3/x.js',
  'node_modules 12/x.js',
  '.svelte-kit 2/generated/x.js',
  'build 2/index.html',
  '.siteorigin/cache 2/deps.json',
  '.siteorigin/lock 2.json',
  '.siteorigin/lock 3.json',
  '.siteorigin/state 2.json',
  '.vercel/output 2/config.json',
  '.netlify/v1 2/config.json',
  '.wrangler/deploy 2/config.json'
];

/** What the project keeps: the originals, and every copy of the author's own or that only looks like one of the app's. */
const KEPT = [
  'node_modules/vite/package.json',
  '.svelte-kit/generated/x.js',
  'build/index.html',
  '.siteorigin/cache/deps.json',
  '.siteorigin/lock.json',
  '.siteorigin/state.json',
  '.vercel/output/config.json',
  '.netlify/v1/config.json',
  '.wrangler/deploy/config.json',
  '.siteorigin/history 2/history.json',
  '.siteorigin/notes 2.json',
  'siteorigin 2/site.json',
  'src 2/routes/+page.svelte',
  'static 2/a.txt',
  'package 2.json',
  'package-lock 2.json',
  '.git 2/HEAD',
  '.vercel 2/project.json',
  '.wrangler 2/state/x',
  'src/node_modules 2/x.js',
  'src/build 2/a.js',
  'node_modules 1/x.js',
  'node_modules 02/x.js',
  'node_modules 2b/x.js',
  'node_modules-2/x.js',
  'lock 2.json',
  '.siteorigin/lock 2.json.bak',
  '.siteorigin/cache 2.json'
];

describe('which names are a cloud drive’s conflict copies', () => {
  it('reads a folder’s number after its name and a file’s before its extension, numbered from 2', () => {
    expect(conflictCopyOf('node_modules 2')).toBe('node_modules');
    expect(conflictCopyOf('node_modules 13')).toBe('node_modules');
    expect(conflictCopyOf('.siteorigin 2')).toBe('.siteorigin');
    expect(conflictCopyOf('lock 2.json', 'file')).toBe('lock.json');
    expect(conflictCopyOf('lock 10.json', 'file')).toBe('lock.json');
    for (const name of ['node_modules', 'node_modules 1', 'node_modules 02', 'node_modules 2b', 'node_modules-2', ' 2'])
      expect(conflictCopyOf(name), name).toBeNull();
    for (const name of ['lock.json', 'lock 1.json', 'lock 2', 'lock.json 2', 'lock 2.json.bak'])
      expect(conflictCopyOf(name, 'file'), name).toBeNull();
    // A copy of a copy is of the copy, never of the original: one number at a time.
    expect(conflictCopyOf('node_modules 2 3')).toBe('node_modules 2');
    expect(conflictCopyOf('lock 2 3.json', 'file')).toBe('lock 2.json');
  });
});

describe('removing the conflict copies of what the app generates', () => {
  it('removes each one where its original belongs and keeps everything else', async () => {
    const dir = temp('remove');
    files(dir, [...GENERATED_COPIES, ...KEPT]);
    const removed = await removeConflictCopies(dir);
    const copies = [
      'node_modules 2',
      'node_modules 3',
      'node_modules 12',
      '.svelte-kit 2',
      'build 2',
      '.siteorigin/cache 2',
      '.siteorigin/lock 2.json',
      '.siteorigin/lock 3.json',
      '.siteorigin/state 2.json',
      '.vercel/output 2',
      '.netlify/v1 2',
      '.wrangler/deploy 2'
    ];
    expect(removed.map((p) => relative(dir, p).split(sep).join('/')).sort()).toEqual(copies.sort());
    for (const p of removed) expect(existsSync(p), p).toBe(false);
    expect(tree(dir)).toEqual([...KEPT].sort());
  });

  it('keeps a copy with no original beside it, or one of another kind: it may be the author’s own', async () => {
    const dir = temp('lone');
    files(dir, [
      'build 2/index.html',
      '.siteorigin/cache 2/deps.json',
      '.siteorigin/lock 2.json',
      'node_modules',
      '.svelte-kit 2/x.js',
      '.svelte-kit/x.js'
    ]);
    const removed = await removeConflictCopies(dir);
    expect(removed).toEqual([join(dir, '.svelte-kit 2')]);
    expect(tree(dir)).toEqual([
      '.siteorigin/cache 2/deps.json',
      '.siteorigin/lock 2.json',
      '.svelte-kit/x.js',
      'build 2/index.html',
      'node_modules'
    ]);
  });

  it('never removes a link of a copy’s name nor anything through one, nor a copy of the wrong kind', async () => {
    const dir = temp('links');
    const outside = temp('outside');
    files(outside, ['cache 2/deps.json', 'x.js']);
    symlinkSync(outside, join(dir, 'node_modules 2'), 'junction');
    symlinkSync(outside, join(dir, '.siteorigin'), 'junction');
    // A file named as a folder's copy, beside the folder.
    writeFileSync(join(dir, 'build 2'), 'a file');
    mkdirSync(join(dir, 'build'));
    mkdirSync(join(dir, 'node_modules'));
    expect(await removeConflictCopies(dir)).toEqual([]);
    expect(tree(outside)).toEqual(['cache 2/deps.json', 'x.js']);
    expect(existsSync(join(dir, 'node_modules 2'))).toBe(true);
    expect(existsSync(join(dir, 'build 2'))).toBe(true);
    // A folder named as a file's copy.
    const other = temp('kinds');
    files(other, ['.siteorigin/lock 2.json/x', '.siteorigin/lock.json']);
    expect(await removeConflictCopies(other)).toEqual([]);
    expect(tree(other)).toEqual(['.siteorigin/lock 2.json/x', '.siteorigin/lock.json']);
  });

  it('removes no more once the project is no longer open for editing', async () => {
    const dir = temp('closed');
    const copies = ['node_modules 2/x.js', 'build 2/x.html', '.siteorigin/lock 2.json'];
    files(dir, [...copies, 'node_modules/x.js', 'build/x.html', '.siteorigin/lock.json']);
    expect(await removeConflictCopies(dir, { stillOpen: () => false })).toEqual([]);
    expect(copies.every((p) => existsSync(join(dir, p)))).toBe(true);
    // Closed after the first went: asked again before the second, which stays, and never after.
    let asked = 0;
    const removed = await removeConflictCopies(dir, { stillOpen: () => ++asked === 1 });
    expect(removed).toHaveLength(1);
    expect(asked).toBe(2);
    expect(copies.filter((p) => existsSync(join(dir, p)))).toHaveLength(2);
  });

  it('removes nothing from a folder that is not there, and never throws', async () => {
    expect(await removeConflictCopies(join(tmpdir(), 'so-copies-missing', 'nowhere'))).toEqual([]);
  });
});

describe('the open’s look for files left in the cloud only', () => {
  /** What the look walks to: find with the production expression, every file it reaches printed in place of the dataless test. */
  const walked = (dir: string) =>
    new Promise<string[]>((resolve, reject) =>
      execFile('/usr/bin/find', cloudLookArgs(dir, ['-print0']), { encoding: 'utf8' }, (error, stdout) => {
        if (error) return reject(error);
        resolve(
          stdout
            .split('\0')
            .filter(Boolean)
            .map((p) => relative(dir, p))
            .sort()
        );
      })
    );

  it('names each copy where its original is, as find matches it (whole path, at its depth), on every platform', () => {
    const args = cloudLookArgs('/p [1]', ['-print0']);
    // Each copy's test is `( -depth n -regex r )`; find matches the regex against the whole path.
    const named: Array<{ depth: number; regex: RegExp }> = [];
    for (let i = 0; i < args.length; i++)
      if (args[i] === '-depth') named.push({ depth: Number(args[i + 1]), regex: new RegExp(`^${args[i + 3]}$`) });
    const passed = (rel: string) => named.some((t) => rel.split('/').length === t.depth && t.regex.test(`/p [1]/${rel}`));
    for (const rel of [
      'node_modules 2',
      'node_modules 13',
      '.svelte-kit 2',
      'build 12',
      '.siteorigin/cache 2',
      '.siteorigin/lock 2.json',
      '.siteorigin/state 3.json',
      '.vercel/output 2',
      '.netlify/v1 2',
      '.wrangler/deploy 2',
      '.svelte-kit/cache',
      '.svelte-kit/cache 2'
    ])
      expect(passed(rel), rel).toBe(true);
    for (const rel of [
      'node_modules',
      'node_modules 1',
      'node_modules 02',
      'node_modules 2b',
      'src/node_modules 2',
      'src/build 2',
      'xbuild 2',
      'build',
      '.siteorigin/lock.json',
      '.siteorigin/lock 2.jsonx',
      '.siteorigin/lockx 2.json',
      '.siteorigin/lock 2xjson',
      'siteorigin/cache 2',
      '.siteorigin/history 2',
      'src/.siteorigin/lock 2.json',
      '.vercel 2',
      '.svelte-kit/output 2',
      '.svelte-kit/cachex',
      'src/.svelte-kit/cache',
      '.svelte-kit/generated',
      'xsvelte-kit/cache',
      '.svelte-kit/cache/vite'
    ])
      expect(passed(rel), rel).toBe(false);
    // Folders are passed over with all in them, files on their own, and only the rest are tested as the caller asks.
    expect(args.slice(-4)).toEqual(['-type', 'f', '-print0', ')']);
    expect(args).toContain('-prune');
  });

  it.runIf(process.platform === 'darwin')(
    'passes over the website tools and the copies of what the app generates, and walks the author’s copies',
    async () => {
      const dir = temp('look');
      files(dir, [
        ...GENERATED_COPIES,
        ...KEPT,
        'workers/api/node_modules 2/x.js',
        '.svelte-kit/cache/vite/deps/svelte.js',
        '.svelte-kit/generated/root.js'
      ]);
      const reached = await walked(dir);
      // Vite's cache too, as when it lived among the tools (project-tools.ts); SvelteKit's generated files are looked at.
      for (const p of [...GENERATED_COPIES, 'node_modules/vite/package.json', '.svelte-kit/cache/vite/deps/svelte.js'])
        expect(reached, p).not.toContain(p);
      expect(reached).toContain('.svelte-kit/generated/root.js');
      // A copy is passed over only where its original is: a page may import from a folder of its own of that name.
      for (const p of [...KEPT.filter((p) => !p.startsWith('node_modules/')), 'workers/api/node_modules 2/x.js'])
        expect(reached, p).toContain(p);
    }
  );

  it.runIf(process.platform === 'darwin')('reads a project folder whose path has a pattern’s characters as plain text', async () => {
    const dir = join(temp('look'), 'a [site] (1).*');
    files(dir, ['src/a.svelte', 'build 2/x.html', '.siteorigin/lock 2.json']);
    expect(await walked(dir)).toEqual(['src/a.svelte']);
  });
});

describe('copies of the project’s source', () => {
  it('leave out the copies of every top-level folder a copy never carries, and keep the author’s', async () => {
    const src = temp('src');
    const left = [
      'node_modules 2/x.js',
      '.svelte-kit 2/x.js',
      'build 2/index.html',
      '.vercel 2/project.json',
      '.netlify 3/x',
      '.SiteOrigin 2/history/history.json',
      // Contributors' staged submissions (#4329), in the folder and in a sync tool's numbered or bracketed copy of it.
      `.siteorigin/editorial/proposals/${'a'.repeat(64)}/proposal.json`,
      `.siteorigin/editorial/media/${'b'.repeat(64)}/image`,
      `.siteorigin 3/editorial/receipts/${'c'.repeat(64)}/receipt.json`,
      `.siteorigin (1)/editorial/proposals/${'d'.repeat(64)}/proposal.json`,
      `.siteorigin (Someone’s conflicted copy 2026-12-07)/editorial/media/${'e'.repeat(64)}/image`,
      'node_modules (1)/x.js',
      '.git 2/HEAD',
      '.wrangler 2/state/x',
      'workers/.wrangler 2/x'
    ];
    const kept = [
      'siteorigin 2/site.json',
      'src 2/routes/+page.svelte',
      'static 2/a.txt',
      'package 2.json',
      'src/node_modules 2/x.js',
      'src/build 2/a.js',
      'node_modules 1/x.js',
      'build notes/a.md',
      'static (1)/a.txt',
      'build (notes)x/a.md'
    ];
    files(src, [...left, ...kept]);
    for (const opts of [{}, { keepPrivate: true }, { handover: true }]) {
      const dest = join(temp('dest'), 'copy');
      await copyProjectSource(src, dest, opts);
      expect(tree(dest), JSON.stringify(opts)).toEqual([...kept].sort());
    }
    // Still where they were: leaving a copy out removes nothing from the project.
    expect(tree(src)).toEqual([...left, ...kept].sort());
    for (const p of left) expect(sourcePathKept(src, join(src, p)), p).toBe(false);
  });
});
