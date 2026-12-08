import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const compiler = join(root, 'node_modules/typescript/bin/tsc');
// Per-project incremental caches live in .tmp/ (gitignored), one file per tsconfig.
export const cacheDir = join(root, '.tmp', 'typecheck');
export const projects = [
  'tsconfig.node.json',
  'tests/tsconfig.json',
  'tsconfig.web.json',
  'relay/tsconfig.json',
  'relay/writer/tsconfig.json',
  'signin/tsconfig.json'
];

/** The cache file for one tsconfig, unique per project path. */
export function buildInfoPath(project) {
  const dir = dirname(project);
  const name = `${dir === '.' ? '' : `${dir.replace(/[\\/]/g, '-')}-`}${basename(project, '.json')}`;
  return join(cacheDir, `${name}.tsbuildinfo`);
}

/** The tsc arguments for one project: incremental with its own cache, or a plain full check when fresh. */
export function tscArgs(project, { fresh = false } = {}) {
  const args = ['--max-old-space-size=8192', compiler, '--noEmit', '-p', project];
  if (!fresh) args.push('--incremental', '--tsBuildInfoFile', buildInfoPath(project));
  return args;
}

function main() {
  const fresh = process.argv.includes('--fresh');
  if (fresh) rmSync(cacheDir, { recursive: true, force: true });
  else mkdirSync(cacheDir, { recursive: true });
  for (const project of projects) {
    const result = spawnSync(process.execPath, tscArgs(project, { fresh }), { stdio: 'inherit', cwd: root });
    if (result.error) throw result.error;
    // tsc exits 1 or 2 for the same diagnostics, depending on whether it could write a cache file.
    if (result.status !== 0) process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
