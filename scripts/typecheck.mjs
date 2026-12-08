import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const compiler = join(root, 'node_modules/typescript/bin/tsc');
// Per-project incremental caches live in .tmp/ (gitignored), one file per tsconfig.
const cacheRoot = join(root, '.tmp', 'typecheck');
export const projects = [
  'tsconfig.node.json',
  'tests/tsconfig.json',
  'tsconfig.web.json',
  'relay/tsconfig.json',
  'relay/writer/tsconfig.json',
  'signin/tsconfig.json'
];

function read(path) {
  try {
    return readFileSync(join(root, path));
  } catch {
    return '';
  }
}

/**
 * The cache is keyed on everything that changes how modules resolve without touching a source file: the tsconfigs,
 * the lockfile and the compiler. tsc's own incremental state misses those, so a changed key starts a clean cache.
 */
export function cacheKey() {
  const hash = createHash('sha256');
  for (const path of ['tsconfig.base.json', 'package-lock.json', 'node_modules/typescript/package.json', ...projects]) {
    hash.update(path).update(read(path));
  }
  return hash.digest('hex').slice(0, 12);
}

export const cacheDir = join(cacheRoot, cacheKey());

/** The cache file for one tsconfig, unique per project path. */
export function buildInfoPath(project) {
  const dir = dirname(project);
  const name = `${dir === '.' ? '' : `${dir.replace(/[\\/]/g, '-')}-`}${basename(project, '.json')}`;
  return join(cacheDir, `${name}.tsbuildinfo`);
}

/**
 * The tsc arguments for one project, writing its cache to `buildInfo`. A fresh check passes a throwaway location
 * instead of `buildInfoPath`: `composite` projects (which also report TS6307) always write a cache, so the file has
 * to go somewhere that is deleted afterwards, never into the checkout.
 */
export function tscArgs(project, buildInfo = buildInfoPath(project)) {
  return ['--max-old-space-size=8192', compiler, '--noEmit', '-p', project, '--incremental', '--tsBuildInfoFile', buildInfo];
}

function main() {
  const fresh = process.argv.includes('--fresh');
  const scratch = fresh ? mkdtempSync(join(tmpdir(), 'typecheck-')) : '';
  if (fresh) rmSync(cacheRoot, { recursive: true, force: true });
  else {
    // Caches from an older key are stale for good.
    try {
      for (const entry of readdirSync(cacheRoot))
        if (join(cacheRoot, entry) !== cacheDir) rmSync(join(cacheRoot, entry), { recursive: true, force: true });
    } catch {}
    mkdirSync(cacheDir, { recursive: true });
  }
  for (const project of projects) {
    const result = spawnSync(process.execPath, tscArgs(project, fresh ? join(scratch, `${basename(buildInfoPath(project))}`) : undefined), {
      stdio: 'inherit',
      cwd: root
    });
    if (result.error) throw result.error;
    // tsc exits 1 or 2 for the same diagnostics, depending on whether it could write a cache file.
    if (result.status !== 0) {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      process.exit(1);
    }
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

// A symlinked path (macOS /var vs /private/var) must still count as running this file.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
