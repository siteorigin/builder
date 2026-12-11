import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { browserBundlePlugin } from './scripts/browser-bundle.ts';

/**
 * Three suites, told apart by file name (CLAUDE.md, Testing):
 *
 * - `unit` (`tests/unit/*.test.ts`): plain Node tests, the default. Every change runs the ones it reaches
 *   (`npm run test:changed`), and `npm test` runs them all.
 * - `browser` (`*-browser.test.ts`): tests that launch Chromium through Playwright. Run on purpose
 *   (`npm run test:browser`), by the stabilize pass and by the release workflows, never per change.
 * - `slow` (`*-slow.test.ts`): exhaustive sweeps and real subprocess, network and benchmark runs. Run like `browser`
 *   (`npm run test:slow`).
 *
 * A bare `vitest` run is the unit suite alone; `--project browser`, `--project slow` or naming a browser or slow test
 * file picks another. A unit test that imports Playwright fails (tests/unit/helpers/unit-only.ts): name it
 * `*-browser.test.ts`.
 */
const SEPARATE = /-(?:browser|slow)\.test\.ts$/;
const namesSeparateFile = process.argv.slice(2).some((arg) => !arg.startsWith('-') && SEPARATE.test(arg));
const namesProject = process.argv.some((arg) => arg === '--project' || arg.startsWith('--project='));
/**
 * Files a run leaves out, comma-separated: scripts/test-unit.mjs runs its serial files apart this way, since a project
 * ignores `--exclude` on the command line.
 */
const apart = (process.env.SITEORIGIN_TEST_APART ?? '').split(',').filter(Boolean);

/**
 * Workers: spotexec gives each job its share of the VM's CPUs (`SPOTEXEC_CPUS`), where four jobs to an 8-vCPU VM at
 * six workers each kept every CPU queued and ran large selections past their timeout. On a machine of its own, half
 * its CPUs (up to eight), since several agents run tests here at once. A CI runner is its own.
 */
const spotexecCpus = Number(process.env.SPOTEXEC_CPUS);
const workers =
  Number.isInteger(spotexecCpus) && spotexecCpus > 0
    ? spotexecCpus
    : process.env.CI
      ? Math.max(1, availableParallelism())
      : Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2)));

export default defineConfig({
  // The preview bridge is served bundled (src/runtime/dev-plugin.ts), and the tests run the same bundle.
  plugins: [browserBundlePlugin()],
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@engine': resolve('src/engine'),
      '@generator': resolve('src/generator'),
      '@pipeline': resolve('src/pipeline'),
      '@catalogue': resolve('src/catalogue'),
      '@agent': resolve('src/agent'),
      '@runtime': resolve('src/runtime')
    }
  },
  test: {
    environment: 'node',
    setupFiles: ['tests/unit/setup.ts'],
    // A change to any of these runs the whole suite under `--changed`, as scripts/test-changed.mjs selects it. The
    // committed theme releases and their lock are read from disk, not imported, so `--changed` would not follow them.
    forceRerunTriggers: [
      '**/package.json',
      '**/package-lock.json',
      '**/{vitest,vite}.config.*',
      '**/tests/unit/setup.ts',
      '**/tests/unit/helpers/unit-only.ts',
      '**/tests/unit/helpers/no-browser.ts',
      '**/resources/packs.lock.json',
      '**/resources/packs/**',
      '**/resources/packs-dev/**',
      // The sign-in Worker is bundled by wrangler from its config at test time (tests/unit/signin-worker.test.ts), not
      // imported, so `--changed` would not follow a change to it either.
      '**/signin/src/**',
      '**/signin/wrangler.toml'
    ],
    // Native file watchers and media workers share this machine's filesystem and event queues across test files.
    // Keep the suite parallel; the filesystem-sensitive files run serially in scripts/test-unit.mjs.
    maxWorkers: workers,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    ...(namesSeparateFile || namesProject ? {} : { project: ['unit'] }),
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          exclude: ['tests/unit/**/*-browser.test.ts', 'tests/unit/**/*-slow.test.ts', ...apart],
          setupFiles: ['tests/unit/helpers/unit-only.ts'],
          // A run of several projects (the release workflows', or `vitest related`) takes them one after another: each
          // sets its own workers, and Vitest runs projects with different workers only in separate groups.
          sequence: { groupOrder: 0 }
        }
      },
      {
        extends: true,
        // Each worker drives a Chromium of several processes of its own: a worker for every CPU kept a VM's queue at twice its
        // CPUs and CPU-heavy browser tests ran past their timeouts.
        test: {
          name: 'browser',
          include: ['tests/unit/**/*-browser.test.ts'],
          exclude: apart,
          maxWorkers: Math.max(1, Math.floor((workers * 3) / 4)),
          sequence: { groupOrder: 1 }
        }
      },
      {
        extends: true,
        test: { name: 'slow', include: ['tests/unit/**/*-slow.test.ts'], exclude: apart, testTimeout: 120_000, sequence: { groupOrder: 2 } }
      }
    ]
  }
});
