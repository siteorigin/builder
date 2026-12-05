import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for Electron's utility process: tests decide what the worker says. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  posted: unknown[] = [];
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  kill() {
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}
const workers: FakeWorker[] = [];
const forked: Array<{ env?: Record<string, string> }> = [];
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getVersion: () => '0.0.0' },
  utilityProcess: {
    fork: (_path: string, _args: string[], opts: { env?: Record<string, string> }) => {
      forked.push(opts);
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }
  }
}));
const traced: string[] = [];
vi.mock('../../src/main/trace', () => ({ trace: (area: string, ...args: unknown[]) => traced.push(`${area}: ${args.join(' ')}`) }));

const { DevServer, SLOW_START_MS, setSlowStartLog, viteDebugNamespaces } = await import('../../src/main/runtime/manager');

afterEach(() => {
  setSlowStartLog(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  workers.length = 0;
  forked.length = 0;
  traced.length = 0;
});

const PARTS = [
  { part: 'config file', ms: 412 },
  { part: 'config hooks', ms: 26_140 },
  { part: 'resolving config', ms: 30 },
  { part: 'server setup', ms: 480 },
  { part: 'configureServer hooks', ms: 95 },
  { part: 'finishing', ms: 3 }
];

/** Start a server whose worker goes through every step, each taking `ms[i]`, and is ready after the last. */
async function startTaking(ms: [number, number, number, number, number], extra: (w: FakeWorker) => void = () => {}) {
  vi.useFakeTimers();
  const logged: string[] = [];
  setSlowStartLog((line) => logged.push(line));
  const dev = new DevServer('/project');
  const started = dev.start();
  const w = workers[0];
  extra(w);
  await vi.advanceTimersByTimeAsync(ms[0]);
  for (const [i, step] of (['loading', 'creating', 'listening', 'first-page'] as const).entries()) {
    w.emit('message', { type: 'step', step });
    if (step === 'listening') w.emit('message', { type: 'create-parts', parts: PARTS });
    await vi.advanceTimersByTimeAsync(ms[i + 1]);
  }
  w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
  await started;
  expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:1' });
  return logged;
}

describe('a slow preview start that works (#3416)', () => {
  it('writes one line to the log with how long each step took, and the parts of creating the server', async () => {
    const logged = await startTaking([200, 1_600, 27_160, 100, 4_000]);
    expect(logged).toEqual([
      'A preview start took 33.1 s: Starting the preview process 200 ms, Loading Vite 1.6 s, Creating the dev server 27.2 s (config file 412 ms, config hooks 26.1 s, resolving config 30 ms, server setup 480 ms, configureServer hooks 95 ms, finishing 3 ms), Starting the dev server 100 ms, Waiting for the home page 4.0 s.'
    ]);
    expect(traced).toContain(`preview: ${logged[0]}`);
  });

  it('writes nothing for a start under the threshold', async () => {
    const logged = await startTaking([100, 300, SLOW_START_MS - 1_000, 100, 400]);
    expect(logged).toEqual([]);
    expect(traced.some((l) => l.includes('A preview start took'))).toBe(false);
  });

  it('logs the steps alone when the worker sent no parts it can read', async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    setSlowStartLog((line) => logged.push(line));
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    w.emit('message', { type: 'step', step: 'creating' });
    w.emit('message', { type: 'create-parts', parts: [{ part: 'unheard of', ms: 3 }] });
    await vi.advanceTimersByTimeAsync(SLOW_START_MS);
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    expect(logged).toEqual(['A preview start took 10.0 s: Starting the preview process 0 ms, Creating the dev server 10.0 s.']);
  });
});

describe('Vite’s own debug output, opted into (#3416)', () => {
  it('reads the opt-in', () => {
    expect(viteDebugNamespaces(undefined)).toBeNull();
    expect(viteDebugNamespaces('')).toBeNull();
    expect(viteDebugNamespaces('0')).toBeNull();
    expect(viteDebugNamespaces('false')).toBeNull();
    expect(viteDebugNamespaces('1')).toBe('vite:*');
    expect(viteDebugNamespaces('true')).toBe('vite:*');
    expect(viteDebugNamespaces('vite:config,vite:deps')).toBe('vite:config,vite:deps');
  });

  it('is off unless asked for: no DEBUG, and what the worker prints is its log as before', async () => {
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    expect(forked[0].env?.DEBUG).toBeUndefined();
    w.stderr.emit('data', '2026-12-05T10:00:00.000Z vite:config resolved\n');
    expect(traced.some((l) => l.startsWith('vite debug:'))).toBe(false);
    expect(dev.logs.map((l) => l.message)).toEqual(['2026-12-05T10:00:00.000Z vite:config resolved\n']);
    await dev.stop();
  });

  it('hands the preview DEBUG and sends its debug lines to the trace, keeping everything else in the log', async () => {
    vi.stubEnv('SITEORIGIN_VITE_DEBUG', '1');
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    expect(forked[0].env?.DEBUG).toBe('vite:*');
    w.stderr.emit('data', '2026-12-05T10:00:00.000Z vite:config resolved\n2026-12-05T10:00:00.002Z vite:deps scanning\nError: a real failure\n');
    expect(traced.filter((l) => l.startsWith('vite debug:'))).toEqual(['vite debug: 2026-12-05T10:00:00.000Z vite:config resolved', 'vite debug: 2026-12-05T10:00:00.002Z vite:deps scanning']);
    expect(dev.logs.map((l) => l.message.trim())).toEqual(['Error: a real failure']);
    await dev.stop();
  });
});
