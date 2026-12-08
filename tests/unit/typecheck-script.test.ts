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

  it('can send the cache to a throwaway location for a fresh check', () => {
    const args: string[] = tscArgs('relay/tsconfig.json', '/scratch/x.tsbuildinfo');
    expect(args[args.indexOf('--tsBuildInfoFile') + 1]).toBe('/scratch/x.tsbuildinfo');
    expect(args).not.toContain('false');
  });

  it('keys the cache on the configs, lockfile and compiler so a resolution change starts clean', () => {
    expect(cacheKey()).toMatch(/^[0-9a-f]{12}$/);
    expect(cacheDir.endsWith(cacheKey())).toBe(true);
  });
});
