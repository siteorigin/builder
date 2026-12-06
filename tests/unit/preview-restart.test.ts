import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for Electron's utility process: tests decide what the worker says and when it exits. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  posted: unknown[] = [];
  postMessage(m: unknown) {
    this.posted.push(m);
    // Asked to stop, it does.
    if ((m as { type?: string }).type === 'stop') queueMicrotask(() => this.emit('exit', 0));
  }
  kill() {
    queueMicrotask(() => this.emit('exit', null));
    return true;
  }
}
const workers: FakeWorker[] = [];
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp', getVersion: () => '0.0.0' },
  utilityProcess: {
    fork: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }
  }
}));
vi.mock('../../src/main/trace', () => ({ trace: () => {} }));

const { DevServer, PREVIEW_HEALTHY_MS } = await import('../../src/main/runtime/manager');

afterEach(() => {
  vi.useRealTimers();
  workers.length = 0;
});

/** The latest worker says it is ready, the way a start that served its first page does. */
function ready(n: number) {
  workers[workers.length - 1].emit('message', { type: 'ready', url: `http://127.0.0.1:${n}` });
}

/** The latest worker dies, and whatever the server does about it (asking, starting again) runs. */
async function crash() {
  workers[workers.length - 1].emit('exit', 1);
  await vi.advanceTimersByTimeAsync(0);
}

describe('a preview that keeps crashing after it starts (#3834)', () => {
  it('is restarted once, then left stopped with its error, however often it said it was ready', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const started = dev.start();
    ready(1);
    await started;
    await vi.advanceTimersByTimeAsync(5_000);
    await crash();
    // Started again once.
    expect(workers).toHaveLength(2);
    ready(2);
    expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:2' });
    // It serves its first page and dies again soon after: no third start, the error card instead.
    await vi.advanceTimersByTimeAsync(5_000);
    await crash();
    expect(workers).toHaveLength(2);
    expect(dev.status).toMatchObject({ state: 'error', message: 'The preview process stopped unexpectedly.' });
    expect((dev.status as { detail: string }).detail).toContain('The preview process exited with code 1.');
    await dev.stop();
  });

  it('earns its restart back once it has run healthily for a while', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const started = dev.start();
    ready(1);
    await started;
    await crash();
    expect(workers).toHaveLength(2);
    ready(2);
    // Up long enough after its restart: a crash now is a fresh one, met with another restart.
    await vi.advanceTimersByTimeAsync(PREVIEW_HEALTHY_MS);
    await crash();
    expect(workers).toHaveLength(3);
    ready(3);
    // And a quick crash after that restart still ends the loop.
    await vi.advanceTimersByTimeAsync(1_000);
    await crash();
    expect(workers).toHaveLength(3);
    expect(dev.status).toMatchObject({ state: 'error' });
    await dev.stop();
  });

  it('still starts when asked to again after the loop was stopped', async () => {
    vi.useFakeTimers();
    const dev = new DevServer('/project');
    const started = dev.start();
    ready(1);
    await started;
    await crash();
    ready(2);
    await crash();
    expect(dev.status).toMatchObject({ state: 'error' });
    // Stopped and started again (the app's Try again starts a server of its own; this one starts alike), with its
    // restart back: a quick crash now is restarted once more.
    await dev.stop();
    const again = dev.start();
    expect(workers).toHaveLength(3);
    ready(3);
    await again;
    expect(dev.status).toEqual({ state: 'ready', url: 'http://127.0.0.1:3' });
    await crash();
    expect(workers).toHaveLength(4);
    await dev.stop();
  });

  it('counts the healthy minute from its first word that it is ready, and not a moment less', async () => {
    vi.useFakeTimers();
    expect(PREVIEW_HEALTHY_MS).toBe(60_000);
    const dev = new DevServer('/project');
    const started = dev.start();
    ready(1);
    await started;
    await crash();
    ready(2);
    // Said again near the end of the minute: no fresh minute from there.
    await vi.advanceTimersByTimeAsync(PREVIEW_HEALTHY_MS - 1_000);
    ready(2);
    await vi.advanceTimersByTimeAsync(1_000);
    await crash();
    expect(workers).toHaveLength(3);
    ready(3);
    // One ms short of the minute: the loop ends.
    await vi.advanceTimersByTimeAsync(PREVIEW_HEALTHY_MS - 1);
    await crash();
    expect(workers).toHaveLength(3);
    expect(dev.status).toMatchObject({ state: 'error' });
    await dev.stop();
  });
});
