import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { editorPlan } from '../../src/main/editor-models/catalogue';
import { openNative } from '../../src/main/editor-models/native';
import type { EditorBackend } from '@shared/editor-models';

const launch = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: launch
}));

/** An in-memory pipe. No child process and no device required. */
function pipe(backend: EditorBackend) {
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    exitCode: null,
    killed: false,
    kill: vi.fn(() => {
      child.killed = true;
      queueMicrotask(() => child.emit('close'));
    })
  });
  launch.mockImplementationOnce(() => {
    queueMicrotask(() => stdout.write(JSON.stringify({ ready: true, backend, context: 24576 }) + '\n'));
    return child;
  });
  const frames: Array<{ id: number; limit: number; prompt: number[] }> = [];
  stdin.setEncoding('utf8').on('data', (s: string) => frames.push(JSON.parse(s)));
  const answer = (id: number) => stdout.write(JSON.stringify({ id, tokens: [42], stop: 'eos' }) + '\n');
  return { child, frames, answer };
}
describe('preparing the native editor engine', () => {
  it('waits for the GPU before reporting ready, then starts a separate context for the first chat', async () => {
    const { child, frames, answer } = pipe('vulkan');
    const plan = editorPlan('win32-x64', 'local-2b');
    const stop = new AbortController();
    const done = vi.fn();
    const loading = openNative('.tmp/gpu', plan, false, stop.signal);
    void loading.then(done);
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(done).not.toHaveBeenCalled();
    expect(frames[0]).toEqual({ id: 1, prompt: Array(512).fill(198), limit: 2 });
    answer(1);
    const gpu = await loading;
    expect(gpu.backend).toBe('vulkan');
    const response = gpu.generate([1, 2, 3], 8, stop.signal);
    expect(frames[1]).toEqual({ id: 2, prompt: [1, 2, 3], limit: 8 });
    answer(2);
    expect(await response).toEqual({ tokens: [42], stop: 'eos' });
    await gpu.close();
    expect(child.kill).toHaveBeenCalledOnce();
  });
  it('stops a cancelled GPU load before a chat can use it', async () => {
    const { child, frames } = pipe('vulkan');
    const stop = new AbortController();
    const loading = openNative('.tmp/gpu', editorPlan('win32-x64', 'local-0.8b'), false, stop.signal);
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    stop.abort();
    await expect(loading).rejects.toThrow('engine stopped');
    expect(child.kill).toHaveBeenCalledOnce();
  });
  it.each(['cpu', 'mlx'] as const)('only permits verified CPU tool follow-ups on %s', async (backend) => {
    const { frames, answer } = pipe(backend);
    const signal = new AbortController().signal;
    const device = await openNative('.tmp/device', editorPlan(backend === 'mlx' ? 'darwin-arm64' : 'linux-x64', 'local-2b'), false, signal);
    try {
      for (const mode of ['start', 'continue', undefined] as const) {
        const response = device.generate([1, 2], 4, signal, mode);
        const id = frames.length;
        const context = backend === 'cpu' && mode ? { toolContext: mode } : {};
        answer(id);
        await response;
        expect(frames.at(-1)).toStrictEqual({ id, prompt: [1, 2], limit: 4, ...context });
      }
    } finally {
      await device.close();
    }
  });

  it.each(['compact', 'balanced', 'fast'] as const)('passes the %s memory option separately from CPU fallback', async (buffers) => {
    for (const backend of ['mlx', 'cpu'] as const) {
      const apple = backend === 'mlx';
      pipe(backend);
      const device = await openNative(
        '.tmp/device',
        editorPlan(apple ? 'darwin-arm64' : 'win32-x64', 'local-2b', 'q6', buffers),
        !apple,
        new AbortController().signal
      );
      const [, args, options] = launch.mock.calls.at(-1)!;
      expect(args.slice(1)).toEqual([...(apple ? [] : ['--cpu']), ...(buffers === 'balanced' ? [] : ['--' + buffers])]);
      expect(options.windowsHide).toBe(true);
      await device.close();
    }
  });

  it.each(['cpu', 'mlx'] as const)('skips GPU preparation for %s', async (backend) => {
    const { frames } = pipe(backend);
    const device = await openNative(
      '.tmp/device',
      editorPlan(backend === 'mlx' ? 'darwin-arm64' : 'win32-x64', 'local-2b'),
      backend === 'cpu',
      new AbortController().signal
    );
    expect(frames).toEqual([]);
    await device.close();
  });
});
