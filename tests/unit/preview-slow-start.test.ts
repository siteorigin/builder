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
let tracingOn = true;
vi.mock('../../src/main/trace', () => ({ trace: (area: string, ...args: unknown[]) => traced.push(`${area}: ${args.join(' ')}`), tracing: () => tracingOn }));

const { DevServer, SLOW_START_MS, setSlowStartLog, viteDebugNamespaces } = await import('../../src/main/runtime/manager');

afterEach(() => {
  setSlowStartLog(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  workers.length = 0;
  forked.length = 0;
  traced.length = 0;
  tracingOn = true;
});

const PARTS = [
  { part: 'config load', ms: 412 },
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
      'A preview start took 33.1 s: Starting the preview process 200 ms, Loading Vite 1.6 s, Creating the dev server 27.2 s (config load 412 ms, config hooks 26.1 s, resolving config 30 ms, server setup 480 ms, configureServer hooks 95 ms, finishing 3 ms), Starting the dev server 100 ms, Waiting for the home page 4.0 s.'
    ]);
    expect(traced).toContain(`preview: ${logged[0]}`);
  });

  it('writes nothing for a start under the threshold', async () => {
    const logged = await startTaking([100, 300, SLOW_START_MS - 1_000, 100, 400]);
    expect(logged).toEqual([]);
    expect(traced.some((l) => l.includes('A preview start took'))).toBe(false);
  });

  it('writes its line once, however often the worker says it is ready', async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    setSlowStartLog((line) => logged.push(line));
    const dev = new DevServer('/project');
    const started = dev.start();
    const w = workers[0];
    await vi.advanceTimersByTimeAsync(SLOW_START_MS);
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    await started;
    w.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' });
    expect(logged).toHaveLength(1);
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
    expect(viteDebugNamespaces(' FALSE ')).toBeNull();
    // Everything but the namespaces that print the project's environment and config, unless they are named.
    expect(viteDebugNamespaces('1')).toBe('vite:*,-vite:env,-vite:config');
    expect(viteDebugNamespaces(' True ')).toBe('vite:*,-vite:env,-vite:config');
    expect(viteDebugNamespaces('vite:config,vite:deps')).toBe('vite:config,vite:deps');
  });

  it('is off unless asked for: the preview gets no DEBUG', async () => {
    vi.stubEnv('SITEORIGIN_VITE_DEBUG', '');
    const dev = new DevServer('/project');
    void dev.start();
    expect(forked[0].env?.DEBUG).toBeUndefined();
    expect(forked[0].env?.DEBUG_COLORS).toBeUndefined();
    await dev.stop();
  });

  it('asks for nothing while no trace is being written, as it would have nowhere to go', async () => {
    vi.stubEnv('SITEORIGIN_VITE_DEBUG', '1');
    tracingOn = false;
    const dev = new DevServer('/project');
    void dev.start();
    expect(forked[0].env?.DEBUG).toBeUndefined();
    await dev.stop();
  });

  it('hands the preview DEBUG when asked for, and traces each record it sends, masked, never in its log', async () => {
    vi.stubEnv('SITEORIGIN_VITE_DEBUG', '1');
    const dev = new DevServer('/project');
    void dev.start();
    const w = workers[0];
    expect(forked[0].env).toMatchObject({ DEBUG: 'vite:*,-vite:env,-vite:config', DEBUG_COLORS: '0' });
    w.emit('message', { type: 'vite-debug', message: '2026-12-05T10:00:00.000Z vite:config {\n  define: { KEY: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" }\n}' });
    const records = traced.filter((l) => l.startsWith('vite debug:'));
    expect(records).toHaveLength(1);
    expect(records[0]).toContain('vite:config {\n  define');
    expect(records[0]).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(dev.logs).toEqual([]);
    await dev.stop();
  });
});
