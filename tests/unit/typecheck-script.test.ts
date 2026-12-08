import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without declarations
import { buildInfoPath, cacheDir, cacheKey, projects, tscArgs } from '../../scripts/typecheck.mjs';

describe('typecheck script', () => {
  it('gives every tsconfig its own cache file inside the gitignored .tmp directory', () => {
    const paths: string[] = projects.map((p: string) => buildInfoPath(p));
    expect(new Set(paths).size).toBe(projects.length);
    for (const p of paths) {
      expect(p.startsWith(cacheDir)).toBe(true);
      expect(p.endsWith('.tsbuildinfo')).toBe(true);
    }
    expect(cacheDir).toMatch(/[\\/]\.tmp[\\/]/);
  });

  it('checks incrementally against the project cache by default', () => {
    const args: string[] = tscArgs('relay/tsconfig.json');
    expect(args).toContain('--incremental');
    expect(args[args.indexOf('--tsBuildInfoFile') + 1]).toBe(buildInfoPath('relay/tsconfig.json'));
  });

  it('runs a plain full check, with no cache file, when fresh', () => {
    const args: string[] = tscArgs('relay/tsconfig.json', { fresh: true });
    expect(args).not.toContain('--tsBuildInfoFile');
    // composite projects would otherwise still write a .tsbuildinfo beside their tsconfig
    expect(args.slice(args.indexOf('--incremental'), args.indexOf('--incremental') + 2)).toEqual(['--incremental', 'false']);
    expect(args.slice(args.indexOf('--composite'), args.indexOf('--composite') + 2)).toEqual(['--composite', 'false']);
  });

  it('keys the cache on the configs, lockfile and compiler so a resolution change starts clean', () => {
    expect(cacheKey()).toMatch(/^[0-9a-f]{12}$/);
    expect(cacheDir.endsWith(cacheKey())).toBe(true);
  });
});
