// The macOS and Windows release workflows smoke-test the packaged app before anything of it is uploaded, so a broken
// launch, a missing native dependency or a starter that won't preview stops that OS's release (#3877). The smoke test
// itself is tests/e2e/packaged.mjs, run on the build runners; this checks the wiring.
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import macosText from '../../.github/workflows/release-macos.yml?raw';
import windowsText from '../../.github/workflows/release-windows.yml?raw';

type Step = {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string;
  'continue-on-error'?: unknown;
  with?: Record<string, unknown>;
};
type Job = { needs?: string | string[]; if?: string; 'continue-on-error'?: unknown; steps: Step[] };
type Workflow = { jobs: Record<string, Job> };

const macos = load(macosText) as Workflow;
const workflows = {
  macos: { workflow: macos, packages: /electron-builder --mac/, upload: /^mac-/ },
  windows: { workflow: load(windowsText) as Workflow, packages: /npm run dist -- --win/, upload: /^release-windows$/ }
};

const needsOf = (job: Job) => (job.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs]);
/** Every job `name` waits on, directly or through the jobs it waits on. */
function upstream(workflow: Workflow, name: string, seen = new Set<string>()): Set<string> {
  for (const need of needsOf(workflow.jobs[name])) if (!seen.has(need)) upstream(workflow, need, seen.add(need));
  return seen;
}

describe.each(Object.entries(workflows))('the %s release workflow', (_os, { workflow, packages, upload }) => {
  const build = workflow.jobs.build;
  const steps = build.steps;
  // The command itself, not a line that only mentions it (an `echo npm run test:packaged` would test nothing).
  const smoke = steps.findIndex((s) => s.run?.trim() === 'npm run test:packaged');
  const uploads = steps.map((s, i) => [s, i] as const).filter(([s]) => s.uses?.startsWith('actions/upload-artifact@'));
  const release = uploads.filter(([s]) => upload.test(String(s.with?.name ?? '')));

  it('smoke-tests the packaged app in the build job, after packaging it', () => {
    expect(smoke).toBeGreaterThan(-1);
    const packaged = steps.findIndex((s) => packages.test(s.run ?? ''));
    expect(packaged).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(packaged);
  });

  it('lets a failed smoke test fail the job, on tag runs and dry runs alike', () => {
    expect(steps[smoke]['continue-on-error']).toBeUndefined();
    expect(steps[smoke].if).toBeUndefined();
    expect(build['continue-on-error']).toBeUndefined();
    // Its timeout is the step's own, so a hung app can't hold the job for the job's whole budget.
    expect((steps[smoke] as { 'timeout-minutes'?: number })['timeout-minutes']).toBeGreaterThan(0);
  });

  it('uploads the release artifacts only after the smoke test has passed', () => {
    expect(release).toHaveLength(1);
    for (const [step, i] of release) {
      expect(i).toBeGreaterThan(smoke);
      expect(step.if).toBeUndefined();
    }
  });

  it('keeps the smoke test’s evidence only when it failed, under a name the release never collects', () => {
    const evidence = uploads.filter(([s]) => !upload.test(String(s.with?.name ?? '')));
    expect(evidence).toHaveLength(1);
    const [step, i] = evidence[0];
    expect(i).toBeGreaterThan(smoke);
    expect(step.if).toBe(`failure() && steps.${steps[smoke].id}.outcome == 'failure'`);
    expect(String(step.with?.name)).toMatch(/^packaged-smoke-/);
  });

  it('publishes only from a run whose build, and so whose smoke test, passed', () => {
    expect(workflow.jobs.publish).toBeDefined();
    expect(upstream(workflow, 'publish').has('build')).toBe(true);
    for (const name of ['publish', ...upstream(workflow, 'publish')])
      expect(workflow.jobs[name].if ?? '').not.toMatch(/always\(\)|failure\(\)|cancelled\(\)|success\(\)\s*\|\|/);
  });

  it('publishes the artifact the smoke-tested build uploaded, never the smoke test’s evidence', () => {
    const published = String(workflow.jobs.publish.steps.find((s) => s.uses === './.github/actions/publish-release')?.with?.artifact_name);
    // The artifacts that reach the publish: the build's own, or on macOS what assemble collects from the builds.
    const assemble = workflow.jobs.assemble;
    const collected = assemble?.steps.find((s) => s.uses?.startsWith('actions/download-artifact@'))?.with?.pattern;
    const evidence = String(uploads.find(([s]) => !upload.test(String(s.with?.name ?? '')))?.[0].with?.name);
    if (assemble) {
      // A shell-style pattern: only `*` is special in the one the workflow uses.
      const pattern = new RegExp(
        `^${String(collected)
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')}$`
      );
      expect(release.every(([s]) => pattern.test(String(s.with?.name)))).toBe(true);
      expect(pattern.test(evidence)).toBe(false);
      expect(assemble.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))?.with?.name).toBe(published);
    } else {
      expect(release.map(([s]) => s.with?.name)).toEqual([published]);
    }
    expect(evidence).not.toBe(published);
  });
});

describe('the macOS smoke test', () => {
  it('runs the app each architecture built, from the folder electron-builder writes it to', () => {
    const step = macos.jobs.build.steps.find((s) => s.run?.trim() === 'npm run test:packaged') as Step & { env?: Record<string, string> };
    expect(step.env?.APP_BIN).toBe(
      "dist/${{ matrix.arch == 'arm64' && 'mac-arm64' || 'mac' }}/SiteOrigin Builder.app/Contents/MacOS/SiteOrigin Builder"
    );
  });
});
