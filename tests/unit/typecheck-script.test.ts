import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without declarations
import { buildInfoPath, cacheDir, projects, tscArgs } from '../../scripts/typecheck.mjs';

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
    expect(args).not.toContain('--incremental');
    expect(args).not.toContain('--tsBuildInfoFile');
  });
});
