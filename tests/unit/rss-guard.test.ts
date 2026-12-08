/**
 * The unit tests' RSS ceiling (#4569): scripts/test-unit.mjs watches every Vitest worker with what it started, kills
 * one that passes the ceiling, names its test file and peak, and exits 1. The sampling is driven by a scripted `ps`;
 * the last test runs the real script on a fixture that holds memory split across two processes.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMIT_MB, describeBreach, limitFrom, parsePs, suiteOf, supported, treeOf, watchRss } from '../../scripts/rss-guard.mjs';

const MB = 1024 * 1024;

/** A `ps` listing: [pid, ppid, RSS in MiB] rows, in `ps`'s KiB. */
const listing = (rows: [number, number, number][]) => rows.map(([pid, ppid, mb]) => `  ${pid}  ${ppid}  ${mb * 1024}`).join('\n');

/** Runs the guard over a script of `ps` listings, one per sample, and returns what it did. */
async function guardOver(samples: string[], options: { limitMb: number; markerDir?: string; fail?: boolean }) {
  const killed: number[] = [];
  const warnings: string[] = [];
  let at = 0;
  const guard = watchRss({
    root: 100,
    limit: options.limitMb * MB,
    intervalMs: 1,
    markerDir: options.markerDir,
    ps: async () => {
      if (options.fail) throw new Error('ps: fork failed');
      return samples[Math.min(at++, samples.length - 1)];
    },
    kill: (pid: number) => void killed.push(pid),
    onWarning: (message: string) => void warnings.push(message)
  });
  try {
    await expect.poll(() => (options.fail ? warnings.length > 0 : at >= samples.length), { timeout: 5000, interval: 5 }).toBe(true);
  } finally {
    await guard.stop();
  }
  return { killed, warnings, breaches: guard.breaches, peaks: guard.peaks };
}

/** Whether `pid` is running: listed by `ps` and not a zombie. */
function alive(pid: number): boolean {
  try {
    return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .startsWith('Z');
  } catch {
    return false;
  }
}

describe('rss-guard', () => {
  it('reads the ceiling from the environment', () => {
    expect(limitFrom({})).toBe(DEFAULT_LIMIT_MB * MB);
    expect(limitFrom({ SITEORIGIN_TEST_RSS_LIMIT_MB: '512' })).toBe(512 * MB);
    expect(limitFrom({ SITEORIGIN_TEST_RSS_LIMIT_MB: 'lots' })).toBe(DEFAULT_LIMIT_MB * MB);
    expect(limitFrom({ SITEORIGIN_TEST_RSS_LIMIT_MB: '0' })).toBeNull();
    expect(limitFrom({ SITEORIGIN_TEST_RSS_LIMIT_MB: ' 0 ' })).toBeNull();
    expect(limitFrom({ SITEORIGIN_TEST_RSS_LIMIT_MB: '-5' })).toBe(4096 * MB);
    expect(DEFAULT_LIMIT_MB).toBe(4096);
    expect(supported('darwin') && supported('linux') && !supported('win32')).toBe(true);
  });

  it('parses ps and walks the tree under a root', () => {
    const table = parsePs(
      `${listing([
        [100, 1, 50],
        [101, 100, 10],
        [102, 100, 20],
        [103, 102, 30],
        [9, 1, 1]
      ])}\nbad line\n`
    );
    expect(table.get(103)).toEqual({ pid: 103, ppid: 102, rss: 30 * MB });
    expect(treeOf(table, 100).sort()).toEqual([100, 101, 102, 103]);
    expect(treeOf(table, 404)).toEqual([]);
    const markers: Record<number, string> = { 102: 'tests/unit/b.test.ts' };
    expect(suiteOf(103, table, 100, (pid) => markers[pid] ?? null)).toBe('tests/unit/b.test.ts');
    expect(suiteOf(101, table, 100, (pid) => markers[pid] ?? null)).toBeNull();
  });

  it('kills a worker whose processes together pass the ceiling, descendants first, and names its test file', async () => {
    const markerDir = mkdtempSync(join(tmpdir(), 'rss-guard-test-'));
    try {
      writeFileSync(join(markerDir, '102'), 'tests/unit/heavy-browser.test.ts');
      // Worker 102 and its Chromium (103, 104) grow until together they pass 1000 MiB; no one of them does.
      const { killed, breaches } = await guardOver(
        [
          listing([
            [100, 1, 200],
            [101, 100, 300],
            [102, 100, 300],
            [103, 102, 300],
            [104, 103, 300]
          ]),
          listing([
            [100, 1, 200],
            [101, 100, 300],
            [102, 100, 400],
            [103, 102, 400],
            [104, 103, 400]
          ]),
          listing([
            [100, 1, 200],
            [101, 100, 300]
          ])
        ],
        { limitMb: 1000, markerDir }
      );
      expect(killed).toEqual([104, 103, 102]);
      expect(breaches).toEqual([{ pid: 102, suite: 'tests/unit/heavy-browser.test.ts', peak: 1200 * MB, processes: 3 }]);
      expect(describeBreach(breaches[0], 1000 * MB)).toBe(
        'RSS guard: tests/unit/heavy-browser.test.ts (pid 102) reached 1.17 GB across 3 processes, past the 0.98 GB ceiling (SITEORIGIN_TEST_RSS_LIMIT_MB), and was stopped.'
      );
    } finally {
      rmSync(markerDir, { recursive: true, force: true });
    }
  });

  it('measures Vitest itself alone, and kills the whole run when it passes the ceiling', async () => {
    const { killed, breaches } = await guardOver(
      [
        listing([
          [100, 1, 900],
          [101, 100, 900]
        ]),
        listing([
          [100, 1, 1100],
          [101, 100, 900],
          [102, 101, 10]
        ])
      ],
      { limitMb: 1000 }
    );
    expect(killed).toEqual([102, 101, 100]);
    expect(breaches).toEqual([{ pid: 100, suite: null, peak: 1100 * MB, processes: 3 }]);
  });

  it('kills at the first sample past the ceiling, never at it, and only once', async () => {
    const { killed, breaches } = await guardOver(
      [
        listing([
          [100, 1, 100],
          [101, 100, 1000]
        ]),
        listing([
          [100, 1, 100],
          [101, 100, 1001]
        ]),
        listing([
          [100, 1, 100],
          [101, 100, 1500]
        ])
      ],
      { limitMb: 1000 }
    );
    // Still listed (a zombie not yet reaped) is still stopped: one kill, one report.
    expect(killed).toEqual([101]);
    expect(breaches.map((b) => b.peak)).toEqual([1001 * MB]);
  });

  it('measures a pid afresh once it has left the table', async () => {
    const { killed } = await guardOver(
      [
        listing([
          [100, 1, 100],
          [101, 100, 1100]
        ]),
        listing([[100, 1, 100]]),
        listing([
          [100, 1, 100],
          [101, 100, 1100]
        ])
      ],
      { limitMb: 1000 }
    );
    expect(killed).toEqual([101, 101]);
  });

  it('reports a breach it sampled even when Vitest exits before the sample is read', async () => {
    let release: (text: string) => void = () => {};
    const killed: number[] = [];
    const guard = watchRss({
      root: 100,
      limit: 1000 * MB,
      intervalMs: 1,
      ps: () => new Promise<string>((done) => (release = done)),
      kill: (pid: number) => void killed.push(pid)
    });
    await expect.poll(() => release.length, { timeout: 5000, interval: 5 }).toBe(1);
    const stopping = guard.stop();
    release(
      listing([
        [100, 1, 100],
        [101, 100, 1100]
      ])
    );
    await stopping;
    expect(guard.breaches.map((b) => b.pid)).toEqual([101]);
    expect(killed).toEqual([101]);
  });

  it('kills nothing under the ceiling, keeps each worker’s peak and says when ps keeps failing', async () => {
    const quiet = await guardOver(
      [
        listing([
          [100, 1, 100],
          [101, 100, 600],
          [102, 101, 300]
        ]),
        listing([
          [100, 1, 100],
          [101, 100, 200]
        ])
      ],
      {
        limitMb: 1000
      }
    );
    expect(quiet.killed).toEqual([]);
    expect(quiet.peaks.get(101)).toBe(900 * MB);
    const failing = await guardOver([], { limitMb: 1000, fail: true });
    expect(failing.warnings).toEqual(['RSS guard: ps has failed 20 times in a row (ps: fork failed).']);
  });

  it.runIf(supported())(
    'stops a test file whose processes pass the ceiling, names it with its peak and exits 1',
    async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'rss-guard-run-'));
      const childFile = join(scratch, 'child.pid');
      let child = 0;
      try {
        const script = resolve('scripts/test-unit.mjs');
        const config = 'tests/unit/fixtures/rss-guard/vitest.config.mjs';
        const run = spawn(process.execPath, [script, 'run', '--config', config], {
          cwd: resolve('.'),
          // Each process holds 200 MiB over its own baseline: neither alone reaches 400 MiB, the two together do.
          env: { ...process.env, SITEORIGIN_TEST_RSS_LIMIT_MB: '400', RSS_HOG_MB: '200', RSS_HOG_CHILD: childFile },
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let output = '';
        run.stdout.on('data', (chunk) => (output += chunk));
        run.stderr.on('data', (chunk) => (output += chunk));
        const status = await new Promise<number | null>((done) => run.once('close', (code) => done(code)));

        const line =
          /RSS guard: tests\/unit\/fixtures\/rss-guard\/hog\.fixture\.ts \(pid \d+\) reached (\d+\.\d\d) GB across 2 processes, past the 0\.39 GB ceiling/;
        expect(output).toMatch(line);
        expect(Number(line.exec(output)![1])).toBeGreaterThanOrEqual(0.39);
        // The wrapper's own summary, after Vitest finished: the status is the guard's, not only Vitest's.
        expect(output).toContain('The RSS guard stopped these test files for using too much memory:');
        expect(status).toBe(1);
        // The detached child went with the worker that started it: gone, or a zombie waiting to be reaped.
        child = Number(readFileSync(childFile, 'utf8'));
        await expect.poll(() => alive(child), { timeout: 5000, interval: 50 }).toBe(false);
      } finally {
        if (child && alive(child)) process.kill(child, 'SIGKILL');
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    60_000
  );
});
