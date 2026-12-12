// Builds the Hillside Notes website from the reference content (#5596). Run from the repository:
//   node tests/import-corpus/website/make.mjs
// It installs the pinned Eleventy into .tmp/website-make/ (so it needs the network), builds generator/ with the reference
// posts and pages into site/hillside-notes.example.com/, and packs that folder as hillside-notes.zip, the way an author
// zips a site's folder to send it: one folder at the top, named for the site. Packing it needs the `zip` command
// (macOS and Linux have it). Only Eleventy and markdown-it-footnote are pinned: what they depend on is whatever npm
// resolves on the day, so a later build may differ in its markup; the committed site is the seed, not the build.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const reference = join(here, '..', 'reference');
const work = join(root, '.tmp', 'website-make');
const HOST = 'hillside-notes.example.com';
/** Every file's time in the ZIP file, so building it again from the same site makes the same members. */
const STAMP = new Date('2026-12-12T12:00:00Z');

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
writeFileSync(
  join(work, 'package.json'),
  JSON.stringify({ private: true, type: 'module', dependencies: { '@11ty/eleventy': '3.1.8', 'markdown-it-footnote': '4.0.0' } })
);
// npm is a .cmd file on Windows, which only a shell can start.
const windows = process.platform === 'win32';
execFileSync(windows ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], {
  cwd: work,
  stdio: 'inherit',
  shell: windows
});

const src = join(work, 'src');
cpSync(join(here, 'generator'), src, { recursive: true });
// The pictures' own drawing script stays behind: only the pictures are the site's.
cpSync(join(reference, 'posts'), join(src, 'posts'), { recursive: true, filter: (p) => !p.endsWith('.mjs') });
cpSync(join(reference, 'pages'), join(src, 'pages'), { recursive: true });
execFileSync(process.execPath, [join(work, 'node_modules', '@11ty', 'eleventy', 'cmd.cjs'), '--config=src/eleventy.config.mjs', '--quiet'], {
  cwd: work,
  stdio: 'inherit'
});

const built = join(work, '_site');
const site = join(here, 'site', HOST);
rmSync(site, { recursive: true, force: true });
cpSync(built, site, { recursive: true });

// The ZIP file, of a copy named for the site, every member's time the same.
const packing = join(work, 'zip');
const top = join(packing, 'hillside-notes');
cpSync(built, top, { recursive: true });
const stamp = (p) => {
  if (statSync(p).isDirectory()) for (const n of readdirSync(p)) stamp(join(p, n));
  utimesSync(p, STAMP, STAMP);
};
stamp(top);
// Packed beside the copy first, so a packing that fails leaves the committed ZIP file as it was.
const packed = join(work, 'hillside-notes.zip');
execFileSync('zip', ['-r', '-X', '-q', packed, 'hillside-notes'], { cwd: packing, env: { ...process.env, TZ: 'UTC' }, stdio: 'inherit' });
const zip = join(here, 'hillside-notes.zip');
copyFileSync(packed, zip);
console.log(`Built ${site} and ${zip}.`);
