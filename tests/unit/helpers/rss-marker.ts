/**
 * Names the test file this worker is running for the RSS guard (scripts/rss-guard.mjs, #4569): with
 * `SITEORIGIN_TEST_RSS_DIR` set, writes its path, relative to the run's root, to `<dir>/<pid>`. Written to a
 * temporary name and renamed, so the guard never reads half a path. Runs as the first import of tests/unit/setup.ts,
 * before anything that could use much memory.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect } from 'vitest';

const dir = process.env.SITEORIGIN_TEST_RSS_DIR;
const testPath = expect.getState().testPath;
if (dir && testPath) {
  const target = join(dir, String(process.pid));
  try {
    writeFileSync(`${target}.tmp`, relative(process.cwd(), testPath).split('\\').join('/'));
    renameSync(`${target}.tmp`, target);
  } catch {
    // The run's guard has gone (its folder removed): nothing reads the marker.
  }
}
