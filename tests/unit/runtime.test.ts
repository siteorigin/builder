import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolsRun } from '../../src/main/runtime/project-tools';

/** A stand-in for Electron's utility process: tests decide what the worker says and when it exits. */
class FakeWorker extends EventEmitter {
  /** Streams that are still open when the worker exits, as a real process's pipes can be. */
  static pipesOpen = false;
  stdout = Object.assign(new EventEmitter(), { readable: FakeWorker.pipesOpen });
  stderr = Object.assign(new EventEmitter(), { readable: FakeWorker.pipesOpen });
  posted: unknown[] = [];
  killed = false;
  pid?: number;
  /** A worker that ignores being killed (hung in native code). */
  stubborn = false;
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  kill() {
    this.killed = true;
    if (!this.stubborn) queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}
const workers: FakeWorker[] = [];
/** The options each worker was forked with, in order. */
/** Run as each worker is forked, with the options it was forked with. */
let atFork: ((cwd?: string) => void) | null = null;
const forked: Array<{ cwd?: string; env?: Record<string, string>; execArgv?: string[]; serviceName?: string }> = [];
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getVersion: () => '0.0.0' },
  utilityProcess: {
    fork: (_path: string, _args: string[], opts: (typeof forked)[number]) => {
      forked.push(opts);
      atFork?.(opts.cwd);
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }
  }
}));

const {
  BUILD_LIMITS,
  BUILD_V8_FLAGS,
  CHECK_STILL_STUCK,
  CHECK_STUCK,
  DEV_SERVER_V8_FLAGS,
  HOLD_ACK_MS,
  START_LIMITS,
  STOP_LIMITS,
  DevServer,
  buildProject,
  clearStuckChecks,
  nativeCheckStuck,
  prepareDependencies,
  previewOutputReady,
  projectEnv,
  sampleSyspolicyd,
  setCheckSampler,
  syspolicydCpu
} = await import('../../src/main/runtime/manager');
type CheckSample = import('../../src/main/runtime/manager').CheckSample;
const { publicationTempPrefix } = await import('../../src/main/project/fsutil');
const { setCloudFiles } = await import('../../src/main/runtime/cloud-files');

afterEach(() => {
  FakeWorker.pipesOpen = false;
  workers.splice(0);
  forked.splice(0);
  vi.useRealTimers();
});

describe('production build worker', () => {
  it('returns the build result and stops the worker', async () => {
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: true, logs: ['done'] });
    expect(await p).toEqual({ ok: true, error: undefined, logs: ['done'], exited: true });
    expect(workers[0].killed).toBe(true);
  });

  it('forks the build alone with its allocator setting and V8 flags, and the dev server with neither', async () => {
    const p = buildProject('/project');
    expect(BUILD_V8_FLAGS).toEqual(['--heap-growing-percent=20', '--max-semi-space-size=4']);
    expect(forked[0]).toMatchObject({
      serviceName: 'SiteOrigin project build',
      execArgv: ['--js-flags=--heap-growing-percent=20 --max-semi-space-size=4']
    });
    expect([forked[0].env?.NODE_ENV, forked[0].env?.MIMALLOC_PURGE_DELAY]).toEqual(['production', '0']);
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    await p;
    // The dev server's native heap is live data, and its JavaScript keeps V8's own pace.
    const dev = new DevServer('/project');
    void dev.start().catch(() => undefined);
    expect(forked[1].env?.MIMALLOC_PURGE_DELAY).toBeUndefined();
    expect(forked[1].execArgv).toEqual(['--js-flags=--no-flush-bytecode']);
    workers[1].emit('exit', 1);
  });

  it('names the host a server is built for in that build’s environment alone (#2523)', async () => {
    const hosts = ['vercel', 'netlify', 'cloudflare'] as const;
    const builds = hosts.map((host) => buildProject('/project', undefined, { host }));
    // One that names none, started while they run: a Node.js server, or a static website, as the site's settings say.
    const plain = buildProject('/project');
    hosts.forEach((host, i) =>
      expect(forked[i].env).toMatchObject({ NODE_ENV: 'production', MIMALLOC_PURGE_DELAY: '0', SITEORIGIN_ADAPTER: host })
    );
    expect(forked[3].env).not.toHaveProperty('SITEORIGIN_ADAPTER');
    for (const w of workers) w.emit('message', { type: 'built', ok: true, logs: [] });
    await Promise.all([...builds, plain]);
    // Nor does one after them.
    const after = buildProject('/project');
    expect(forked[4].env).not.toHaveProperty('SITEORIGIN_ADAPTER');
    workers[4].emit('message', { type: 'built', ok: true, logs: [] });
    await after;
  });

  it('asks for a server that holds its own packages only in the build told to (#3338)', async () => {
    const builds = [buildProject('/project', undefined, { bundlePackages: true }), buildProject('/project')];
    // Why one couldn't hold a package comes back as the worker said it.
    const failure = { message: '“p” is, or needs, a native addon.', code: 'UNBUNDLED_PACKAGE' };
    workers[0].emit('message', { type: 'built', ok: false, error: failure.message, failure, logs: [] });
    workers[1].emit('message', { type: 'built', ok: true, logs: [] });
    expect(await Promise.all(builds)).toMatchObject([{ ok: false, failure }, { ok: true }]);
    expect(workers.map((w) => w.posted)).toEqual([
      [{ type: 'build', dir: '/project', tools: toolsRun('/project'), bundlePackages: true }],
      [{ type: 'build', dir: '/project', tools: toolsRun('/project') }]
    ]);
  });

  it('builds a static website with the public variables it is given, and nothing else of them (#3041)', async () => {
    const p = buildProject('/project', undefined, {
      publicEnv: {
        PUBLIC_MAP_KEY: 'pk_123',
        PUBLIC_EMPTY: '',
        CRM_KEY: 'sk_live',
        public_lower: 'x',
        PUBLIC_: 'y',
        NODE_ENV: 'development',
        PUBLIC_BAD: 5 as unknown as string
      }
    });
    expect(forked[0].env).toMatchObject({ PUBLIC_MAP_KEY: 'pk_123', PUBLIC_EMPTY: '', NODE_ENV: 'production' });
    for (const name of ['CRM_KEY', 'public_lower', 'PUBLIC_', 'PUBLIC_BAD']) expect(forked[0].env, name).not.toHaveProperty(name);
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    await p;
    // The next build has none of them.
    const next = buildProject('/project');
    expect(forked[1].env).not.toHaveProperty('PUBLIC_MAP_KEY');
    workers[1].emit('message', { type: 'built', ok: true, logs: [] });
    await next;
  });

  it('builds with none of the variables a host sets, whatever the app was started with (#2661)', async () => {
    const markers = ['VERCEL', 'NETLIFY', 'CF_PAGES', 'WORKERS_CI', 'SITEORIGIN_ADAPTER'];
    for (const name of markers) vi.stubEnv(name, '1');
    try {
      const p = buildProject('/project');
      for (const name of markers) expect(forked[0].env).not.toHaveProperty(name);
      workers[0].emit('message', { type: 'built', ok: true, logs: [] });
      await p;
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps what a failed build wrote to stderr', async () => {
    const p = buildProject('/project');
    workers[0].stderr.emit('data', 'no element with id="gone" exists on /contact/\n');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: ['vite warning'] });
    expect(await p).toEqual({
      ok: false,
      error: 'Prerendering failed',
      logs: ['vite warning', 'no element with id="gone" exists on /contact/'],
      exited: true
    });
  });

  it('keeps stderr that arrives after the worker reports a failure', async () => {
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    workers[0].stderr.emit('data', 'The following pages contain links to /contact/#gone, ');
    workers[0].stderr.emit('data', 'but no element with id="gone" exists on /contact/');
    expect((await p).logs).toEqual([
      'The following pages contain links to /contact/#gone, but no element with id="gone" exists on /contact/'
    ]);
  });

  it('keeps what a failed build wrote to stdout, where SvelteKit prints why prerendering failed', async () => {
    const p = buildProject('/project');
    // The cause arrives in pieces on stdout, ahead of the generic error and a pile of progress lines.
    const noise = Array.from({ length: 300 }, (_, i) => `progress ${i}`).join('\n');
    workers[0].stdout.emit('data', `Error: Cannot read properties of undefined (reading 'title')\n    at Contact (src/routes/contact/+pag`);
    workers[0].stdout.emit('data', `e.svelte:9:5)\n${noise}\n`);
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: ['vite warning'] });
    // The route is printed on stderr after the worker has reported, and before it exits.
    workers[0].stderr.emit('data', '500 /contact/ (linked from /)\n');
    const r = await p;
    expect(r.error).toBe('Prerendering failed');
    expect(r.logs[0]).toBe('vite warning');
    expect(r.logs).toContain('500 /contact/ (linked from /)');
    // The cause and its stack frame outlive the 300 progress lines that follow, which are cut down to the last ones.
    expect(r.logs).toContain("Error: Cannot read properties of undefined (reading 'title')");
    expect(r.logs).toContain('    at Contact (src/routes/contact/+page.svelte:9:5)');
    expect(r.logs).toContain('progress 299');
    expect(r.logs).not.toContain('progress 10');
    expect(r.logs.filter((l) => /^… \d+ lines omitted$/.test(l))).toHaveLength(1);
    expect(r.logs.length).toBeLessThan(260);
  });

  it('keeps output that arrives after the worker has already exited', async () => {
    FakeWorker.pipesOpen = true;
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    await vi.waitFor(() => expect(workers[0].killed).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    // The worker has exited, and its pipes still deliver what it wrote.
    workers[0].stdout.emit('data', 'Error: the real cause\n');
    workers[0].stderr.emit('data', '500 GET /contact/\n');
    workers[0].stdout.emit('end');
    workers[0].stderr.emit('end');
    expect((await p).logs).toEqual(['Error: the real cause', '500 GET /contact/']);
  });

  it('stops waiting for pipes that never end', async () => {
    vi.useFakeTimers();
    FakeWorker.pipesOpen = true;
    const p = buildProject('/project');
    workers[0].stdout.emit('data', 'Error: before the report\n');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.streamWaitMs - 50);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(true);
    expect((await p).logs).toEqual(['Error: before the report']);
  });

  it('keeps the exception a worker reported when it then exits before the grace period ends', async () => {
    const failure = { message: 'the root cause', stack: 'Error: the root cause\n    at x' };
    const p = buildProject('/project');
    workers[0].stderr.emit('data', 'stderr detail\n');
    workers[0].emit('message', { type: 'error', message: 'Error: the root cause\n    at x', failure });
    workers[0].emit('exit', 139);
    const r = await p;
    expect(r.failure).toEqual(failure);
    expect(r.error).toMatch(/^The build stopped with an error: Error: the root cause/);
    expect(r.logs).toEqual(['Build process exited (139).', 'stderr detail']);
  });

  it('keeps the first exception a worker reports as the cause, and the later ones as context, under one timer', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    const first = { message: 'the plugin failed' };
    workers[0].emit('message', { type: 'error', message: 'Error: the plugin failed', failure: first });
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.errorGraceMs - 1000);
    workers[0].emit('message', { type: 'error', message: 'Error: cleanup rejected', failure: { message: 'cleanup rejected' } });
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    const r = await p;
    expect(r.failure).toEqual(first);
    expect(r.error).toBe('The build stopped with an error: Error: the plugin failed');
    expect(r.logs).toEqual(['Error: cleanup rejected']);
  });

  it('stops reading the pipes once the result is out', async () => {
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    await p;
    expect(workers[0].stdout.listenerCount('data')).toBe(0);
    expect(workers[0].stderr.listenerCount('data')).toBe(0);
  });

  it('lists what the worker said, then stdout, then stderr', async () => {
    const p = buildProject('/project');
    workers[0].stderr.emit('data', 'from stderr\n');
    workers[0].stdout.emit('data', 'from stdout\n');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: ['from the worker'] });
    expect((await p).logs).toEqual(['from the worker', 'from stdout', 'from stderr']);
  });

  it('hides a credential a build printed as it is read, before any line is cut', async () => {
    const p = buildProject('/project');
    workers[0].stdout.emit('data', 'const apiKey = "sk-live_abcdefgh12345678";\n');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    expect((await p).logs).toEqual(['const apiKey = "…";']);
  });

  it('uses an exception the worker reported earlier when the result only says the build failed', async () => {
    const root = { message: 'the root cause', stack: 'Error: the root cause\n    at x' };
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'error', message: 'Error: the root cause', failure: root });
    workers[0].emit('message', {
      type: 'built',
      ok: false,
      error: 'Prerendering failed',
      failure: { message: 'Prerendering failed' },
      logs: []
    });
    expect((await p).failure).toEqual({ message: 'Prerendering failed', cause: root });
    // A build that goes on to succeed is not failed by it.
    const q = buildProject('/project');
    workers[1].emit('message', { type: 'error', message: 'a stray rejection', failure: root });
    workers[1].emit('message', { type: 'built', ok: true, logs: [] });
    expect((await q).ok).toBe(true);
  });

  it('keeps an error printed in colour, and the last error of a long build, among a flood of progress lines', async () => {
    const p = buildProject('/project');
    const progress = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `progress ${from + i}`).join('\n');
    // Eighty early errors would fill the room kept for the first ones; the last error must still be kept.
    for (let i = 0; i < 90; i++) workers[0].stdout.emit('data', `Error: early ${i}\n`);
    workers[0].stdout.emit('data', `${progress(0, 400)}\n`);
    workers[0].stdout.emit('data', '\x1b[31mTypeError: the last cause\x1b[39m\n');
    workers[0].stdout.emit('data', `${progress(400, 800)}\n`);
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', logs: [] });
    const r = await p;
    expect(r.logs).toContain('Error: early 0');
    expect(r.logs).toContain('\x1b[31mTypeError: the last cause\x1b[39m');
    expect(r.logs).toContain('progress 799');
  });

  it('stops the worker when called off, settles once it has gone, and ignores a result it sends after (#1891)', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const p = buildProject('/project', abort.signal);
    abort.abort();
    expect(workers[0].killed).toBe(true);
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    const r = await p;
    expect(r).toMatchObject({ ok: false, cancelled: true, exited: true });
    expect(vi.getTimerCount()).toBe(0);
    // One called off before it starts forks no worker at all.
    const q = buildProject('/project', abort.signal);
    expect(await q).toMatchObject({ ok: false, cancelled: true });
    expect(workers).toHaveLength(1);
  });

  it('ends a worker called off before it has started once it starts, as the worker no longer goes by itself', async () => {
    const abort = new AbortController();
    const p = buildProject('/project', abort.signal);
    const w = workers[0];
    // Not started yet: Electron's kill does nothing to it.
    w.stubborn = true;
    abort.abort();
    w.killed = false;
    w.stubborn = false;
    w.pid = 4242;
    w.emit('spawn');
    expect(w.killed).toBe(true);
    expect(await p).toMatchObject({ ok: false, cancelled: true, exited: true });
  });

  it('lets a build that finished keep its result when its signal is called off after', async () => {
    const abort = new AbortController();
    const p = buildProject('/project', abort.signal);
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    abort.abort();
    expect(await p).toEqual({ ok: true, error: undefined, logs: [], exited: true });
  });

  it('ignores what a worker says after the build has settled, and leaves no timer running', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: false, error: 'first', logs: [] });
    workers[0].emit('message', { type: 'error', message: 'a stray rejection' });
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.error).toBe('first');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands back what the worker threw, causes included', async () => {
    const failure = { message: 'Prerendering failed', cause: { message: 'title is undefined', plugin: 'sveltekit' } };
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'built', ok: false, error: 'Prerendering failed', failure, logs: [] });
    expect(await p).toEqual({ ok: false, error: 'Prerendering failed', failure, logs: [], exited: true });
  });

  it('keeps a successful build free of what it printed', async () => {
    const p = buildProject('/project');
    workers[0].stdout.emit('data', 'vite v7 building for production...\n');
    workers[0].emit('message', { type: 'built', ok: true, logs: ['a warning'] });
    expect(await p).toEqual({ ok: true, error: undefined, logs: ['a warning'], exited: true });
  });

  it('keeps what the build printed when the worker exits without a result', async () => {
    const p = buildProject('/project');
    workers[0].stdout.emit('data', 'Error: out of memory\n');
    workers[0].emit('exit', 134);
    const r = await p;
    expect(r.error).toMatch(/exited \(134\)/);
    expect(r.logs).toEqual(['Error: out of memory']);
  });

  it('keeps the exception the worker reported with an error it could not return as a result', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    const failure = { message: 'plugin crashed', stack: 'Error: plugin crashed\n    at x' };
    workers[0].stderr.emit('data', 'extra detail\n');
    workers[0].emit('message', { type: 'error', message: 'Error: plugin crashed\n    at x', failure });
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.errorGraceMs);
    const r = await p;
    expect(r.failure).toEqual(failure);
    expect(r.logs).toEqual(['extra detail']);
  });

  it('fails promptly when the worker reports an error and never exits', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'error', message: 'Error: plugin crashed\n    at stack' });
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.errorGraceMs);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/plugin crashed/);
    expect(workers[0].killed).toBe(true);
  });

  it('still takes a result that arrives just after a reported error', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    workers[0].emit('message', { type: 'error', message: 'a stray rejection' });
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    expect((await p).ok).toBe(true);
  });

  it('gives up on a build that takes too long', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.timeoutMs);
    expect((await p).error).toMatch(/too long/);
    expect(workers[0].killed).toBe(true);
  });

  it('waits for the worker to exit before settling, but not forever', async () => {
    vi.useFakeTimers();
    const p = buildProject('/project');
    workers[0].stubborn = true;
    let settled = false;
    void p.then(() => (settled = true));
    workers[0].emit('message', { type: 'built', ok: true, logs: [] });
    await vi.advanceTimersByTimeAsync(BUILD_LIMITS.exitWaitMs - 100);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toBe(true);
    // It says so: the worker may still be writing where it ran (the export keeps no copy of its tools then).
    expect((await p).exited).toBe(false);
  });

  it('reports a worker that exits without a result', async () => {
    const p = buildProject('/project');
    workers[0].stderr.emit('data', 'Segmentation fault');
    workers[0].emit('exit', 139);
    const r = await p;
    expect(r.error).toBe('Build process exited (139).');
    expect(r.logs).toEqual(['Segmentation fault']);
  });
});

describe('preview worker', () => {
  it('keeps the preview server’s compiled code through its idle collections, through the switch its V8 is made from, and leaves a build’s alone', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    workers[0].emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    expect(DEV_SERVER_V8_FLAGS).toEqual(['--no-flush-bytecode']);
    expect(forked[0]).toMatchObject({ serviceName: 'SiteOrigin project runtime', execArgv: ['--js-flags=--no-flush-bytecode'] });
    const built = buildProject('/project');
    workers[1].emit('message', { type: 'built', ok: true, logs: [] });
    await built;
    expect(forked[1].serviceName).toBe('SiteOrigin project build');
    expect(forked[1].execArgv).toEqual([`--js-flags=${BUILD_V8_FLAGS.join(' ')}`]);
    void dev.stop();
    workers[0].emit('exit', null);
  });

  it('kills a worker that ignores both stop and terminate, and waits for it to exit', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const dev = new DevServer('/project');
      const started = dev.start();
      const w = workers[0];
      w.pid = 4242;
      w.stubborn = true;
      w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
      await started;
      let stopped = false;
      void dev.stop().then(() => (stopped = true));
      expect(w.posted.at(-1)).toEqual({ type: 'stop' });
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.termMs);
      expect(w.killed).toBe(true);
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.killMs - STOP_LIMITS.termMs);
      expect(kill).toHaveBeenCalledWith(4242, 'SIGKILL');
      // A replacement must not start beside it: stopping waits for the exit.
      expect(stopped).toBe(false);
      w.emit('exit', null);
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(true);
      expect(dev.status).toEqual({ state: 'idle' });
    } finally {
      kill.mockRestore();
    }
  });

  it('stops waiting for a worker that never exits, after the last limit', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const dev = new DevServer('/project');
      const started = dev.start();
      const w = workers[0];
      w.pid = 4343;
      w.stubborn = true;
      w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
      await started;
      let stopped = false;
      void dev.stop().then(() => (stopped = true));
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.giveUpMs - 1);
      expect(kill).toHaveBeenCalledWith(4343, 'SIGKILL');
      expect(stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(stopped).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });

  it('ends a start still waiting for its process when the server is stopped', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    let started = false;
    void dev.start().then(() => (started = true));
    const w = workers[0];
    void dev.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(true);
    expect(w.posted.at(-1)).toEqual({ type: 'stop' });
  });

  it('holds the preview for a batch once the worker says it holds, then hands it the batch', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    expect(w.posted).toContainEqual(expect.objectContaining({ type: 'start', publicationTempPrefix }));
    let held = false;
    const hold = dev.hold().then((release) => ((held = true), release));
    const asked = w.posted.at(-1) as { type: string; id: string };
    expect(asked).toMatchObject({ type: 'hold' });
    await new Promise((r) => setTimeout(r, 0));
    // Nothing is replaced before the worker holds its watcher's events.
    expect(held).toBe(false);
    w.emit('message', { type: 'held', id: asked.id });
    const release = await hold;
    release(['src/routes/+page.svelte']);
    release(['src/routes/+page.svelte']);
    expect(w.posted.slice(-1)).toEqual([{ type: 'release', id: asked.id, files: ['src/routes/+page.svelte'] }]);
    expect(w.posted.filter((m) => (m as { type: string }).type === 'release')).toHaveLength(1);
  });

  it('goes ahead without a hold the worker does not answer in time, and holds nothing with no preview running', async () => {
    vi.useFakeTimers();
    const idle = new DevServer('/project');
    (await idle.hold())(['src/routes/+page.svelte']);
    expect(workers).toHaveLength(0);
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    let held = false;
    void dev.hold().then(() => (held = true));
    await vi.advanceTimersByTimeAsync(HOLD_ACK_MS - 1);
    expect(held).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(held).toBe(true);
  });

  it('does not start a crashed preview again where it may no longer run', async () => {
    const dev = new DevServer('/project', async () => false);
    const started = dev.start();
    workers[0].emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    workers[0].emit('exit', 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(workers).toHaveLength(1);
    expect(dev.status.state).toBe('error');
  });
});

describe('a preview start that takes its time (#3264)', () => {
  /** Every status the server reports, in order. */
  const watch = (dev: InstanceType<typeof DevServer>) => {
    const seen: Array<Record<string, unknown>> = [];
    dev.onStatus((s) => seen.push(JSON.parse(JSON.stringify(s))));
    return seen;
  };
  const TIMINGS = '[PLUGIN_TIMINGS] JavaScript callbacks ran for 3.5s of this 3.5s build (100%).';
  type Stopped = { state: 'error'; message: string; detail?: string };

  it('keeps a slow start that is still moving, past any fixed time and past one step’s limit in all, until it is ready', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const seen = watch(dev);
    let settled = false;
    void dev.start().then(() => (settled = true));
    const w = workers[0];
    const begun = Date.now();
    // A cold first launch: each step slow, none past its limit, the start well past it in all, mostly printing nothing.
    const plan: Array<[string, number]> = [
      ['loading', 100_000],
      ['creating', 100_000],
      ['listening', 5_000],
      ['first-page', 100_000]
    ];
    for (const [step, takes] of plan) {
      w.emit('message', { type: 'step', step });
      if (step === 'creating') w.emit('message', { type: 'log', level: 'warn', message: TIMINGS });
      await vi.advanceTimersByTimeAsync(takes);
    }
    expect(Date.now() - begun).toBeGreaterThan(START_LIMITS.stepMs * 2);
    expect(settled).toBe(false);
    expect(seen.some((s) => s.state === 'error')).toBe(false);
    expect(w.killed).toBe(false);
    expect(w.posted).not.toContainEqual({ type: 'stop' });
    // The card follows the start step by step, each status the steps so far with when each began, all one attempt.
    const starts = seen.filter((s) => s.state === 'starting') as Array<{ attempt: number; steps: Array<{ step: string; at: number }> }>;
    expect(starts.map((s) => s.steps.map((m) => [m.step, m.at - begun]))).toEqual([
      [['process', 0]],
      [
        ['process', 0],
        ['loading', 0]
      ],
      [
        ['process', 0],
        ['loading', 0],
        ['creating', 100_000]
      ],
      [
        ['process', 0],
        ['loading', 0],
        ['creating', 100_000],
        ['listening', 200_000]
      ],
      [
        ['process', 0],
        ['loading', 0],
        ['creating', 100_000],
        ['listening', 200_000],
        ['first-page', 205_000]
      ]
    ]);
    expect(new Set(starts.map((s) => s.attempt)).size).toBe(1);
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:1' });
  });

  it('stops a start that has made no progress for too long, naming the step it stalled on and leading with the cause', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const dev = new DevServer('/project');
      let settled = false;
      void dev.start().then(() => (settled = true));
      const w = workers[0];
      w.pid = 5151;
      // Stuck for good: it ignores being asked to stop, and being terminated.
      w.stubborn = true;
      w.emit('message', { type: 'step', step: 'loading' });
      await vi.advanceTimersByTimeAsync(20_000);
      w.emit('message', { type: 'step', step: 'creating' });
      await vi.advanceTimersByTimeAsync(60_000);
      // What it prints part way is no progress.
      w.emit('message', { type: 'log', level: 'warn', message: TIMINGS });
      w.stderr.emit('data', 'still resolving the configuration\n');
      await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 60_000 - 1);
      expect(dev.status).toMatchObject({ state: 'starting', steps: [{ step: 'process' }, { step: 'loading' }, { step: 'creating' }] });
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const stopped = dev.status as Stopped;
      expect(stopped.state).toBe('error');
      expect(stopped.message).toBe('The preview timed out while creating the dev server: that step went 2 min without finishing.');
      // The details say it timed out, where, and how long each step took; the timing report is no cause.
      const lines = stopped.detail!.split('\n');
      expect(lines[0]).toBe(stopped.message);
      expect(lines).toContain('  Loading Vite: 20 s');
      expect(lines).toContain('  Creating the dev server: 2 min (stopped here)');
      expect(stopped.detail).toContain('still resolving the configuration');
      expect(stopped.detail).not.toContain('PLUGIN_TIMINGS');
      // A stuck process is not left running behind the card that says it stopped: asked, terminated, then killed.
      expect(w.posted).toContainEqual({ type: 'stop' });
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.termMs);
      expect(w.killed).toBe(true);
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.killMs - STOP_LIMITS.termMs);
      expect(kill).toHaveBeenCalledWith(5151, 'SIGKILL');
      w.emit('exit', null);
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.giveUpMs);
      expect(dev.status).toEqual(stopped);
      // A late word from it changes nothing.
      w.emit('message', { type: 'step', step: 'listening' });
      w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
      expect(dev.status).toEqual(stopped);
    } finally {
      kill.mockRestore();
    }
  });

  it('waits for a stalled start’s process to exit before the server can be started again', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    w.stubborn = true;
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs);
    expect(dev.status.state).toBe('error');
    // Try again stops the server first: that waits for the stuck process, not the server that no longer has one.
    let stopped = false;
    void dev.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(STOP_LIMITS.killMs);
    expect(stopped).toBe(false);
    w.emit('exit', null);
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(true);
    expect(dev.status).toEqual({ state: 'idle' });
  });

  it('ends a stuck start in time however much it keeps printing, and takes no repeated or earlier step as progress', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'creating' });
    for (let at = 0; at < START_LIMITS.stepMs; at += 10_000) {
      w.emit('message', { type: 'log', level: 'warn', message: 'still busy' });
      w.stdout.emit('data', 'busy on stdout\n');
      w.emit('message', { type: 'step', step: at % 20_000 ? 'creating' : 'loading' });
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(dev.status.state).toBe('error');
    expect((dev.status as Stopped).message).toMatch(/while creating the dev server/);
    expect((dev.status as Stopped).detail).toContain('still busy');
  });

  it('shows the error a start threw, not the diagnostic lines logged before it, and stops its process', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'creating' });
    w.emit('message', { type: 'log', level: 'warn', message: TIMINGS });
    w.emit('message', {
      type: 'start-failed',
      message: "Error: Cannot find module '@sveltejs/kit/vite'\n    at loadConfig (vite.config.js:1:1)"
    });
    await started;
    const stopped = dev.status as Stopped;
    expect(stopped.state).toBe('error');
    expect(stopped.message).toBe("The preview hit an error while creating the dev server: Cannot find module '@sveltejs/kit/vite'");
    const lines = stopped.detail!.split('\n');
    expect(lines.slice(0, 2)).toEqual(["Error: Cannot find module '@sveltejs/kit/vite'", '    at loadConfig (vite.config.js:1:1)']);
    // Given once, as the cause: not again among the last lines.
    expect(stopped.detail!.split('Cannot find module').length).toBe(2);
    expect(stopped.detail).not.toContain('PLUGIN_TIMINGS');
    // Its start over with nothing to serve, its process is stopped; it exiting then leaves the cause as it was.
    expect(w.posted).toContainEqual({ type: 'stop' });
    w.emit('message', { type: 'error', message: 'Error: a stray rejection' });
    w.emit('exit', 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(dev.status).toEqual(stopped);
    expect(workers).toHaveLength(1);
  });

  it('goes on with a start that reports an error it survives, and gives that error first should the start then stall', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'creating' });
    w.emit('message', { type: 'error', message: 'Error: ENOENT watching node_modules/.vite\n    at FSWatcher._handleError' });
    expect(dev.status.state).toBe('starting');
    expect(w.posted).not.toContainEqual({ type: 'stop' });
    // Still moving: its next step counts.
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 1);
    w.emit('message', { type: 'step', step: 'listening' });
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 1);
    expect(dev.status.state).toBe('starting');
    await vi.advanceTimersByTimeAsync(1);
    const lines = (dev.status as Stopped).detail!.split('\n');
    expect(lines[0]).toBe('The preview timed out while starting the dev server: that step went 2 min without finishing.');
    expect(lines.slice(1, 4)).toEqual(['', 'It reported an error first:', 'Error: ENOENT watching node_modules/.vite']);
    expect(lines.filter((l) => l.includes('ENOENT'))).toHaveLength(1);
  });

  it('goes on to ready after an error it survives', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'loading' });
    w.emit('message', { type: 'error', message: 'Error: a stray rejection' });
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:1' });
  });

  it('says a process that exits while starting exited, with its code and output, at once and without starting it again', async () => {
    FakeWorker.pipesOpen = true;
    const dev = new DevServer('/project');
    const seen = watch(dev);
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'loading' });
    // One chunk of a pipe: the cause and a timing report, its rows under it.
    w.stderr.emit(
      'data',
      `FATAL ERROR: Reached heap limit Allocation failed\n${TIMINGS}\n  - vite:css (40%)\n  - vite:esbuild (30%)\nwhile loading the config\n`
    );
    w.emit('exit', 134);
    await started;
    // Said at once, so nothing takes it for a start still under way.
    const now = dev.status as Stopped;
    expect(now.message).toBe('The preview process exited with code 134 while loading Vite.');
    expect(now.detail!.split('\n')[0]).toBe(now.message);
    // What its pipes still held comes after it has exited.
    w.stderr.emit('data', 'Abort trap: 6\n');
    w.stdout.emit('end');
    w.stderr.emit('end');
    await new Promise((r) => setTimeout(r, 0));
    const stopped = dev.status as Stopped;
    expect(stopped.message).toBe(now.message);
    expect(stopped.detail).toContain('FATAL ERROR: Reached heap limit Allocation failed');
    expect(stopped.detail).toContain('while loading the config');
    expect(stopped.detail).toContain('Abort trap: 6');
    expect(stopped.detail).not.toMatch(/PLUGIN_TIMINGS|vite:css|vite:esbuild/);
    // It would most likely stop the same way: not started again.
    expect(workers).toHaveLength(1);
    expect(seen.filter((s) => s.state === 'starting')).toHaveLength(2);
  });

  it('takes a failed start that says nothing readable as a failure all the same', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    workers[0].emit('message', { type: 'step', step: 'loading' });
    workers[0].emit('message', { type: 'start-failed', message: { not: 'text' } });
    await started;
    expect(dev.status).toMatchObject({ state: 'error', message: 'The preview hit an error while loading Vite.' });
    expect(workers[0].posted).toContainEqual({ type: 'stop' });
  });

  it('hides a credential printed over two lines in a stopped preview’s details', async () => {
    const dev = new DevServer('/project');
    const started = dev.start();
    workers[0].stderr.emit('data', 'config failed: api_key:\n  "vendor-secret-8899"\n');
    workers[0].emit('exit', 1);
    await started;
    await new Promise((r) => setTimeout(r, 0));
    expect((dev.status as Stopped).detail).toContain('config failed');
    expect((dev.status as Stopped).detail).not.toContain('vendor-secret-8899');
  });

  it('gives a stopped preview’s own output alone, not the last one’s', async () => {
    const dev = new DevServer('/project');
    const first = dev.start();
    workers[0].stderr.emit('data', 'from the first process\n');
    workers[0].emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await first;
    void dev.stop();
    workers[0].emit('exit', null);
    await new Promise((r) => setTimeout(r, 0));
    const second = dev.start();
    workers[1].stderr.emit('data', 'from the second process\n');
    workers[1].emit('exit', 1);
    await second;
    await new Promise((r) => setTimeout(r, 0));
    expect((dev.status as Stopped).detail).toContain('from the second process');
    expect((dev.status as Stopped).detail).not.toContain('from the first process');
  });
});

describe('installing the website tools', () => {
  it('runs nothing in a project that is no longer this app’s to write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-install-'));
    try {
      await expect(
        prepareDependencies(
          dir,
          () => undefined,
          undefined,
          async () => false
        )
      ).rejects.toThrow('Canceled');
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('projectEnv', () => {
  const canonicalNetworkKeys = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'NODE_EXTRA_CA_CERTS',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR'
  ] as const;
  const lowercaseProxyKeys = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'] as const;

  it('passes proxy and CA variables through while stripping secrets (#2918)', () => {
    const canonical: Record<string, string> = {
      HTTP_PROXY: 'http://proxy.example:8080',
      HTTPS_PROXY: 'http://secure-proxy.example:8443',
      ALL_PROXY: 'socks5://socks.example:1080',
      NO_PROXY: 'localhost,127.0.0.1,.internal',
      NODE_EXTRA_CA_CERTS: '/certs/corp-root.pem',
      SSL_CERT_FILE: '/certs/bundle.pem',
      SSL_CERT_DIR: '/certs/dir'
    };
    const lowercase: Record<string, string> = {
      http_proxy: 'http://lower-proxy.example:8080',
      https_proxy: 'http://lower-secure.example:8443',
      all_proxy: 'socks5://lower-socks.example:1080',
      no_proxy: 'localhost'
    };
    const secrets = {
      OPENAI_API_KEY: 'sk-test-openai-secret',
      ANTHROPIC_API_KEY: 'sk-ant-test-secret',
      VERCEL_TOKEN: 'vercel-test-token',
      NETLIFY_AUTH_TOKEN: 'netlify-test-token',
      CLOUDFLARE_API_TOKEN: 'cf-test-token'
    };
    try {
      let env: Record<string, string>;
      if (process.platform === 'win32') {
        // Windows process.env is case-insensitive, so stub one spelling per variable (including mixed case).
        for (const [k, v] of Object.entries({ ...canonical, ...secrets })) {
          vi.stubEnv(k === 'HTTPS_PROXY' ? 'Https_Proxy' : k, v);
        }
        env = projectEnv();
        expect(env).toMatchObject(canonical);
        for (const k of lowercaseProxyKeys) expect(env).not.toHaveProperty(k);
        expect(env).not.toHaveProperty('Https_Proxy');
      } else {
        for (const [k, v] of Object.entries({ ...canonical, ...lowercase, ...secrets })) vi.stubEnv(k, v);
        env = projectEnv();
        expect(env).toMatchObject({ ...canonical, ...lowercase });
      }
      for (const k of Object.keys(secrets)) expect(env).not.toHaveProperty(k);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps explicitly empty proxy and CA values, omits absent ones, and lets extra override them', () => {
    const keysToClear = process.platform === 'win32' ? canonicalNetworkKeys : [...canonicalNetworkKeys, ...lowercaseProxyKeys];
    try {
      for (const k of keysToClear) vi.stubEnv(k, undefined);
      const clean = projectEnv();
      for (const k of [...canonicalNetworkKeys, ...lowercaseProxyKeys]) expect(clean).not.toHaveProperty(k);

      vi.stubEnv('NO_PROXY', '');
      vi.stubEnv('SSL_CERT_DIR', '');
      vi.stubEnv('HTTPS_PROXY', 'http://inherited.example:8443');
      if (process.platform !== 'win32') vi.stubEnv('no_proxy', '');

      const inherited = projectEnv();
      expect(inherited.NO_PROXY).toBe('');
      expect(inherited.SSL_CERT_DIR).toBe('');
      expect(inherited.HTTPS_PROXY).toBe('http://inherited.example:8443');
      if (process.platform !== 'win32') expect(inherited.no_proxy).toBe('');
      expect(inherited).not.toHaveProperty('HTTP_PROXY');

      const overridden = projectEnv({ HTTPS_PROXY: '' });
      expect(overridden.HTTPS_PROXY).toBe('');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('emits only canonical uppercase network keys and Windows system keys on win32', () => {
    const platform = process.platform;
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    try {
      vi.stubEnv('SystemRoot', 'C:\\Windows');
      vi.stubEnv('ComSpec', 'C:\\Windows\\System32\\cmd.exe');
      if (platform !== 'win32') {
        const posix = projectEnv();
        expect(posix).not.toHaveProperty('SystemRoot');
        expect(posix).not.toHaveProperty('ComSpec');
      }

      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      vi.stubEnv('HTTP_PROXY', 'http://proxy.example:8080');
      if (platform !== 'win32') vi.stubEnv('http_proxy', 'http://lower.example:8080');
      const env = projectEnv();
      expect(env.HTTP_PROXY).toBe('http://proxy.example:8080');
      expect(env).not.toHaveProperty('http_proxy');
      expect(env.SystemRoot).toBe('C:\\Windows');
      expect(env.ComSpec).toBe('C:\\Windows\\System32\\cmd.exe');
    } finally {
      if (descriptor) Object.defineProperty(process, 'platform', descriptor);
      vi.unstubAllEnvs();
    }
  });
});

describe('the preview’s output folder and a cloud drive (#3414, #3437)', () => {
  /** Each mark asked for: the folder, how many entries it held then, and how many processes had been forked by then. */
  const marks: Array<{ dir: string; entries: number; forked: number }> = [];
  /** Holds each mark until it settles: a mark still being made. */
  let hold: Promise<void> | null = null;
  let dir = '';
  beforeEach(() => {
    marks.splice(0);
    hold = null;
    dir = mkdtempSync(join(tmpdir(), 'so-generated-'));
    setCloudFiles({
      cloudOnly: async () => false,
      keepLocal: async (...dirs) => {
        for (const d of dirs) marks.push({ dir: d, entries: readdirSync(d).length, forked: forked.length });
        await hold;
        return true;
      },
      marked: async () => null,
      cloudOnlyFiles: async () => [],
      download: async () => true
    });
  });
  afterEach(() => {
    atFork = null;
    for (const w of workers) w.emit('exit', 1);
    setCloudFiles(null);
    rmSync(dir, { recursive: true, force: true });
  });

  it('is made and marked never to be synced while it is empty before a start, which then forks at once and marks nothing', async () => {
    await previewOutputReady(dir);
    expect(marks).toEqual([{ dir: join(dir, '.svelte-kit'), entries: 0, forked: 0 }]);
    void new DevServer(dir).start().catch(() => undefined);
    // Nothing is waited for between the caller's last look and the fork.
    expect(forked).toHaveLength(1);
    expect(marks).toHaveLength(1);
  });

  it('is made by a start that finds it missing, its mark asked for before the fork, without waiting for it', () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const there: boolean[] = [];
    atFork = (cwd) => there.push(existsSync(join(cwd!, '.svelte-kit')));
    void new DevServer(dir).start().catch(() => undefined);
    expect(forked).toHaveLength(1);
    expect(there).toEqual([true]);
    expect(marks).toEqual([{ dir: join(dir, '.svelte-kit'), entries: 0, forked: 0 }]);
    release();
  });

  it('is never marked when it is there already', async () => {
    mkdirSync(join(dir, '.svelte-kit', 'generated'), { recursive: true });
    await previewOutputReady(dir);
    void new DevServer(dir).start().catch(() => undefined);
    expect(forked).toHaveLength(1);
    expect(marks).toEqual([]);
  });

  it('is ready for a second caller only once the mark the first asked for has been made', async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const ready: string[] = [];
    const first = previewOutputReady(dir).then(() => ready.push('first'));
    await vi.waitFor(() => expect(marks).toHaveLength(1));
    const second = previewOutputReady(dir).then(() => ready.push('second'));
    await new Promise((r) => setTimeout(r, 20));
    expect(ready).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(ready.sort()).toEqual(['first', 'second']);
    expect(marks).toHaveLength(1);
  });
});

describe('a start macOS’s security check holds up (#3439)', () => {
  const ROLLDOWN = 'node_modules/@rolldown/binding-darwin-arm64/rolldown-binding.darwin-arm64.node';
  const FSEVENTS = 'node_modules/fsevents/fsevents.node';
  type Stopped = { state: 'error'; message: string; detail?: string };
  /** The files as the worker names them: device and inode, as macOS remembers its check. */
  const ROLLDOWN_ID = '16777232:1001';
  const FSEVENTS_ID = '16777232:1002';
  /** What syspolicyd looks like when the next start held up looks at it. */
  let sample: CheckSample | Promise<CheckSample> = 99.6;
  let samples = 0;
  beforeEach(() => {
    samples = 0;
    setCloudFiles({
      cloudOnly: async () => false,
      keepLocal: async () => true,
      marked: async () => null,
      cloudOnlyFiles: async () => [],
      download: async () => true
    });
    setCheckSampler(async () => (samples++, sample));
  });
  afterEach(() => {
    setCloudFiles(null);
    setCheckSampler(null);
    clearStuckChecks();
    sample = 99.6;
  });

  /** A native binary's load, as the worker reports it: begun, and (`ok` given) ended. */
  const begin = (w: FakeWorker, file: string, id?: string) => w.emit('message', { type: 'native', file, ...(id ? { id } : {}) });
  const end = (w: FakeWorker, file: string, ok = true) => w.emit('message', { type: 'native-loaded', file, ok });
  /** Start `dev`, its worker on the native binaries step. */
  const natives = (dev: InstanceType<typeof DevServer>) => {
    let settled = false;
    void dev.start().then(() => (settled = true));
    const w = workers[workers.length - 1];
    w.emit('message', { type: 'step', step: 'natives' });
    return { w, settled: () => settled };
  };
  /** Start `dev` and have Rolldown's binding load, then the watcher's begin (and, unless held, never end). */
  const heldOnWatcher = async (dev: InstanceType<typeof DevServer>, id = FSEVENTS_ID) => {
    const run = natives(dev);
    begin(run.w, ROLLDOWN, ROLLDOWN_ID);
    await vi.advanceTimersByTimeAsync(200);
    end(run.w, ROLLDOWN);
    begin(run.w, FSEVENTS, id);
    return run;
  };
  /** Stop `dev`'s server, its stuck process gone, ready to start again. */
  const stopped = async (dev: InstanceType<typeof DevServer>, w: FakeWorker) => {
    const done = dev.stop();
    w.emit('exit', null);
    await vi.advanceTimersByTimeAsync(0);
    await done;
  };

  it('names macOS’s security check, not the project, when a native binary’s load never returns, with what it saw in the details', async () => {
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const dev = new DevServer('/project');
      let look!: (s: CheckSample) => void;
      sample = new Promise<CheckSample>((r) => (look = r));
      // Rolldown's binding loads; the watcher's never does (a fake load that never returns), and the process ignores
      // being asked to stop, as one waiting on the check does.
      const { w, settled } = await heldOnWatcher(dev);
      w.pid = 6161;
      w.stubborn = true;
      await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 1);
      expect(dev.status).toMatchObject({ state: 'starting', steps: [{ step: 'process' }, { step: 'natives' }] });
      expect(settled()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled()).toBe(true);
      const now = dev.status as Stopped;
      expect(now.message).toBe(
        'macOS’s security check of the website tools appears to be stuck. Nothing is wrong with the project: restarting your Mac clears a stuck check.'
      );
      expect(now.message).toBe(CHECK_STUCK);
      // Said at once: the binary, how long; syspolicyd's CPU use comes once it has been looked at.
      const lines = now.detail!.split('\n');
      expect(lines.slice(0, 4)).toEqual([
        CHECK_STUCK,
        '',
        `Waited 2 min for macOS’s security check (syspolicyd) of ${FSEVENTS}.`,
        expect.stringMatching(/^A stuck check holds every native binary this Mac has not checked before\. Restarting the Mac clears it/)
      ]);
      expect(lines).toContain('  Loading native binaries: 2 min (stopped here)');
      look(99.6);
      await vi.advanceTimersByTimeAsync(0);
      const told = dev.status as Stopped;
      expect(told.message).toBe(CHECK_STUCK);
      expect(told.detail!.split('\n').slice(2, 5)).toEqual([
        `Waited 2 min for macOS’s security check (syspolicyd) of ${FSEVENTS}.`,
        'syspolicyd was busy, at 100% CPU.',
        expect.stringMatching(/^A stuck check/)
      ]);
      await dev.diagnosed;
      expect(samples).toBe(1);
      // The stuck process is stopped as any stuck start's is: asked, terminated, then killed.
      expect(w.posted).toContainEqual({ type: 'stop' });
      await vi.advanceTimersByTimeAsync(STOP_LIMITS.killMs);
      expect(kill).toHaveBeenCalledWith(6161, 'SIGKILL');
      expect(nativeCheckStuck('/project')).toBe(true);
      // A late word from it changes nothing, nor clears what was seen.
      end(w, FSEVENTS);
      w.emit('message', { type: 'step', step: 'loading' });
      expect(dev.status).toEqual(told);
      expect(nativeCheckStuck('/project')).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });

  it('gives a start that loads that binary again only a short while on it, says it is still stuck, and waits as usual once it loads', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const first = await heldOnWatcher(dev);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs);
    expect((dev.status as Stopped).message).toBe(CHECK_STUCK);
    await stopped(dev, first.w);
    // Try again: Rolldown's binding, which loaded, keeps the full limit; the watcher's gets a short while.
    sample = 3;
    const again = natives(dev);
    begin(again.w, ROLLDOWN, ROLLDOWN_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs);
    expect(dev.status.state).toBe('starting');
    end(again.w, ROLLDOWN);
    begin(again.w, FSEVENTS, FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs - 1);
    expect(dev.status.state).toBe('starting');
    await vi.advanceTimersByTimeAsync(1);
    expect(again.settled()).toBe(true);
    const still = dev.status as Stopped;
    expect(still.message).toBe(
      'macOS’s security check of the website tools still appears to be stuck. Nothing is wrong with the project: restarting your Mac clears a stuck check.'
    );
    expect(still.message).toBe(CHECK_STILL_STUCK);
    await dev.diagnosed;
    expect((dev.status as Stopped).detail!.split('\n').slice(2, 5)).toEqual([
      `Waited 15 s for macOS’s security check (syspolicyd) of ${FSEVENTS}, which it was stuck on in an earlier start too.`,
      'syspolicyd was at 3% CPU.',
      'With syspolicyd not busy, something other than the check may be holding the load.'
    ]);
    await stopped(dev, again.w);
    // A load that fails says nothing of the check, nor does a step past one never said to have ended: still stuck.
    const failed = natives(dev);
    begin(failed.w, FSEVENTS, FSEVENTS_ID);
    end(failed.w, FSEVENTS, false);
    failed.w.emit('message', { type: 'step', step: 'loading' });
    expect(nativeCheckStuck('/project')).toBe(true);
    await stopped(dev, failed.w);
    const skipped = natives(dev);
    begin(skipped.w, FSEVENTS, FSEVENTS_ID);
    skipped.w.emit('message', { type: 'step', step: 'loading' });
    expect(nativeCheckStuck('/project')).toBe(true);
    await stopped(dev, skipped.w);
    // The check works again (the Mac restarted, say): the binary loads, just in time, and is known stuck no longer.
    const cleared = natives(dev);
    begin(cleared.w, FSEVENTS, FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs - 1_000);
    end(cleared.w, FSEVENTS);
    expect(nativeCheckStuck('/project')).toBe(false);
    // Loaded is progress: what comes next has the step's full limit, not what is left of that short while.
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs);
    expect(dev.status.state).toBe('starting');
    cleared.w.emit('message', { type: 'step', step: 'loading' });
    cleared.w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:1' });
    await stopped(dev, cleared.w);
    // So a start after that gives it the full limit again.
    const later = natives(dev);
    begin(later.w, FSEVENTS, FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs * 2);
    expect(dev.status.state).toBe('starting');
    expect(later.settled()).toBe(false);
  });

  it('gives the project’s next copy of a binary the check was stuck on, and that same file anywhere, the short while; other projects’ copies the full limit', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const first = await heldOnWatcher(dev);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs);
    await stopped(dev, first.w);
    // The same file under another project's path (a link to it): the short while, and both projects known stuck.
    const linked = new DevServer('/other');
    const link = natives(linked);
    begin(link.w, 'node_modules/shared/fsevents.node', FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs);
    expect((linked.status as Stopped).message).toBe(CHECK_STILL_STUCK);
    await stopped(linked, link.w);
    expect(nativeCheckStuck('/project')).toBe(true);
    expect(nativeCheckStuck('/other')).toBe(true);
    // A read-only project's private copy (a stage of its own each time) needs the same check.
    const staged = new DevServer('/stage-1', async () => true, '/project');
    const copy = natives(staged);
    begin(copy.w, FSEVENTS, '16777232:2001');
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs);
    expect((staged.status as Stopped).message).toBe(CHECK_STILL_STUCK);
    await stopped(staged, copy.w);
    // The next private copy is another file again: the short while, as for the one before.
    const staged2 = new DevServer('/stage-2', async () => true, '/project');
    const copy2 = natives(staged2);
    begin(copy2.w, FSEVENTS, '16777232:2002');
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs);
    expect((staged2.status as Stopped).message).toBe(CHECK_STILL_STUCK);
    await stopped(staged2, copy2.w);
    // Another project's own copy of the same binary, though, has its own check: the full limit.
    const other = new DevServer('/another');
    const own = natives(other);
    begin(own.w, FSEVENTS, '16777232:3001');
    await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs * 2);
    expect(other.status.state).toBe('starting');
    // And it loading says nothing of this project's.
    end(own.w, FSEVENTS);
    expect(nativeCheckStuck('/project')).toBe(true);
    expect(nativeCheckStuck('/another')).toBe(false);
    // The project's tools set up again (a new file in the same place): loaded, the project's check is clear.
    const reinstalled = natives(dev);
    begin(reinstalled.w, FSEVENTS, '16777232:4001');
    end(reinstalled.w, FSEVENTS);
    expect(nativeCheckStuck('/project')).toBe(false);
  });

  it('keeps today’s message for a stall anywhere else, and takes a native binary named out of turn as nothing', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const { w } = await heldOnWatcher(dev);
    end(w, FSEVENTS);
    w.emit('message', { type: 'step', step: 'loading' });
    await vi.advanceTimersByTimeAsync(60_000);
    // No progress, and no native load now.
    begin(w, FSEVENTS, FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 60_000);
    const stalled = dev.status as Stopped;
    expect(stalled.message).toBe('The preview timed out while loading Vite: that step went 2 min without finishing.');
    expect(stalled.detail!.split('\n')).toContain('  Loading native binaries: 0 s');
    expect(nativeCheckStuck('/project')).toBe(false);
    // Stuck on the step before any binary began to load: no binary to blame, so no word of macOS's check.
    const none = new DevServer('/project');
    natives(none);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs);
    expect((none.status as Stopped).message).toBe(
      'The preview timed out while loading native binaries: that step went 2 min without finishing.'
    );
    // A second binary named while the first is still loading is no progress: the first is the one held up.
    const twice = new DevServer('/project');
    const run = natives(twice);
    begin(run.w, ROLLDOWN, ROLLDOWN_ID);
    await vi.advanceTimersByTimeAsync(60_000);
    begin(run.w, FSEVENTS, FSEVENTS_ID);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs - 60_000);
    expect((twice.status as Stopped).detail).toContain(`Waited 2 min for macOS’s security check (syspolicyd) of ${ROLLDOWN}.`);
    expect(samples).toBe(1);
  });

  it('says a process that exits while loading a native binary exited, not that the check is stuck', async () => {
    const dev = new DevServer('/project');
    const run = natives(dev);
    begin(run.w, FSEVENTS, FSEVENTS_ID);
    run.w.emit('exit', 134);
    await new Promise((r) => setTimeout(r, 0));
    expect(run.settled()).toBe(true);
    expect((dev.status as Stopped).message).toBe('The preview process exited with code 134 while loading native binaries.');
    expect(samples).toBe(0);
    expect(nativeCheckStuck('/project')).toBe(false);
  });

  it('never says a stuck check over the start Try again began meanwhile', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    let look!: (s: CheckSample) => void;
    sample = new Promise<CheckSample>((r) => (look = r));
    const first = await heldOnWatcher(dev);
    await vi.advanceTimersByTimeAsync(START_LIMITS.stepMs);
    expect((dev.status as Stopped).message).toBe(CHECK_STUCK);
    await stopped(dev, first.w);
    const again = natives(dev);
    look(99.6);
    await dev.diagnosed;
    expect(dev.status).toMatchObject({ state: 'starting', steps: [{ step: 'process' }, { step: 'natives' }] });
    await stopped(dev, again.w);
  });

  it('says syspolicyd could not be looked at when the look fails, however it fails', async () => {
    vi.useFakeTimers();
    for (const sampler of [
      async () => {
        throw new Error('no ps');
      },
      () => {
        throw new Error('no ps at all');
      }
    ]) {
      setCheckSampler(sampler);
      const dev = new DevServer('/project');
      await heldOnWatcher(dev);
      await vi.advanceTimersByTimeAsync(START_LIMITS.stuckCheckMs * 9);
      await dev.diagnosed;
      expect((dev.status as Stopped).message).toMatch(/appears to be stuck|still appears to be stuck/);
      expect((dev.status as Stopped).detail).toContain('syspolicyd’s CPU use could not be read.');
    }
  });
});

describe('looking at syspolicyd (#3439)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('reads its CPU use from ps, and nothing when it is not there', () => {
    expect(syspolicydCpu('  0.0 launchd\n 97,5 syspolicyd\n  1.2 Finder\n')).toBe(97.5);
    expect(syspolicydCpu('  0.0 launchd\n100 syspolicyd\n')).toBe(100);
    expect(syspolicydCpu('  0.0 launchd\n  0.0 syspolicyd-helper\n')).toBeNull();
  });

  it('reads what ps prints, and gives undefined for a ps that fails or is not there', async () => {
    const node = process.execPath;
    expect(await sampleSyspolicyd(10_000, [node, ['-e', "console.log('  0.0 launchd\\n 12.5 syspolicyd')"]])).toBe(12.5);
    expect(await sampleSyspolicyd(10_000, [node, ['-e', "console.log('  0.0 launchd')"]])).toBeNull();
    expect(await sampleSyspolicyd(10_000, [node, ['-e', 'process.exit(1)']])).toBeUndefined();
    expect(await sampleSyspolicyd(10_000, ['/no/such/ps', []])).toBeUndefined();
  });

  it('gives up on a look that takes too long, or prints far too much, and ends it rather than waiting for it', async () => {
    const node = process.execPath;
    const dir = mkdtempSync(join(tmpdir(), 'so-ps-'));
    dirs.push(dir);
    /** A stand-in for ps that says its pid, then does `then`. */
    const stuck = (name: string, then: string): [string, string[]] => [
      node,
      ['-e', `require('fs').writeFileSync(${JSON.stringify(join(dir, name))}, String(process.pid)); ${then}`]
    ];
    const gone = async (name: string) => {
      const pid = Number(readFileSync(join(dir, name), 'utf8'));
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });
    };
    let began = Date.now();
    expect(await sampleSyspolicyd(1_500, stuck('slow', 'setTimeout(() => {}, 60_000)'))).toBeUndefined();
    expect(Date.now() - began).toBeLessThan(10_000);
    await gone('slow');
    began = Date.now();
    expect(
      await sampleSyspolicyd(30_000, stuck('loud', "process.stdout.write('x'.repeat(5_000_000)); setTimeout(() => {}, 60_000)"))
    ).toBeUndefined();
    expect(Date.now() - began).toBeLessThan(25_000);
    await gone('loud');
  });

  it.runIf(process.platform === 'darwin')('looks on this Mac', async () => {
    const found = await sampleSyspolicyd(5_000);
    expect(found === null || typeof found === 'number').toBe(true);
  });
});
