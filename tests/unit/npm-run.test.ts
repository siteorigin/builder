import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NPM_LIMITS, NPM_STALLED, runNpmProcess, type NpmError } from '../../src/main/runtime/npm-run';
import type { SpawnFn } from '../../src/main/runtime/process-tree';

/** An npm process as the runner sees it: its output written by the test, killed only by the test's say-so. */
type Fake = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; pid?: number; kill: ReturnType<typeof vi.fn> };

let child: Fake;
let spawned: Array<{ command: string; args: string[]; options: Record<string, unknown> }>;
/** Whether the fake ends when it is sent a signal; `never` ignores every one. */
let obeys: 'term' | 'kill' | 'never';

function fake(): Fake {
  const c = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() }) as Fake;
  c.kill = vi.fn((sig?: NodeJS.Signals) => {
    if (obeys === 'term' || (obeys === 'kill' && sig === 'SIGKILL'))
      queueMicrotask(() => (c.emit('exit', null, sig), c.emit('close', null, sig)));
    return true;
  });
  return c;
}

const spawn = vi.fn((command: string, args: string[], options: Record<string, unknown>) => {
  spawned.push({ command, args, options });
  // taskkill (Windows) ends the tree: here it ends the fake.
  if (command.endsWith('taskkill.exe')) {
    const killer = new EventEmitter();
    queueMicrotask(() => {
      child.emit('exit', 1, null);
      child.emit('close', 1, null);
      killer.emit('exit', 0);
    });
    return killer as unknown as ChildProcess;
  }
  child = fake();
  return child as unknown as ChildProcess;
});

const run = (extra: { signal?: AbortSignal; platform?: NodeJS.Platform; onLine?: (l: string) => void } = {}) =>
  runNpmProcess({
    execPath: '/node',
    args: ['npm-cli.js', 'ci'],
    cwd: '/project',
    env: {},
    onLine: extra.onLine ?? (() => undefined),
    signal: extra.signal,
    platform: extra.platform ?? 'linux',
    spawn: spawn as unknown as SpawnFn
  });

/** How a promise has settled so far, without waiting for it. */
function state<T>(p: Promise<T>) {
  const s: { done: boolean; error?: NpmError } = { done: false };
  p.then(
    () => (s.done = true),
    (e: NpmError) => ((s.done = true), (s.error = e))
  );
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  spawned = [];
  obeys = 'term';
  spawn.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an npm run (#3835)', () => {
  it('starts npm leading a process group of its own outside Windows, and none on Windows', async () => {
    const a = run();
    child.emit('close', 0);
    await a;
    expect(spawned[0].options).toMatchObject({ detached: true, windowsHide: true, cwd: '/project' });
    // Node's options, then npm's script and its arguments.
    expect(spawned[0]).toMatchObject({ command: '/node', args: ['--use-system-ca', 'npm-cli.js', 'ci'] });
    const b = run({ platform: 'win32' });
    child.emit('close', 0);
    await b;
    expect(spawned[1].options).toMatchObject({ detached: false });
    expect(spawned[1].args).toEqual(['--use-system-ca', 'npm-cli.js', 'ci']);
  });

  it.each([258, 259, 330])('installs into a %i-character Windows folder even when it cannot be the working directory', async (length) => {
    const cwd = ('D:\\Client work\\' + 'Téa 50%\\'.repeat(14)).padEnd(length, 's');
    expect(cwd.length).toBe(length);
    const args = ['ci', '--ignore-scripts', '--offline'];
    const p = runNpmProcess({
      execPath: 'C:\\Studio.exe',
      args: ['npm-cli.js', ...args],
      cwd,
      env: {},
      platform: 'win32',
      onLine: () => undefined,
      spawn: spawn as unknown as SpawnFn
    });
    child.emit('close', 0);
    await p;
    const prefix = length >= 259 ? [`--prefix=${cwd}`] : [];
    expect(spawned[0].args).toEqual(['--use-system-ca', 'npm-cli.js', ...prefix, ...args]);
    expect(spawned[0].options.cwd).toBe(length >= 259 ? 'D:\\' : cwd);
  });

  it('stops a run that reports no progress for the limit, its whole group, and reports its last lines', async () => {
    const killGroup = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const p = run();
    child.pid = 4242;
    const s = state(p);
    child.stderr.emit('data', 'npm warn deprecated something@1.0.0\n');
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs / 2);
    // A failed attempt is no progress, but it is what the report says.
    child.stderr.emit(
      'data',
      'npm http fetch GET https://registry.example/a.tgz?X-Amz-Signature=secret attempt 1 failed with ECONNRESET\n'
    );
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs / 2 - 1);
    expect(killGroup).not.toHaveBeenCalled();
    // npm ignores the polite request: it is forced, then no longer waited for.
    await vi.advanceTimersByTimeAsync(1);
    expect(killGroup.mock.calls).toEqual([[-4242, 'SIGTERM']]);
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.graceMs - 1);
    expect(killGroup.mock.calls).toEqual([[-4242, 'SIGTERM']]);
    await vi.advanceTimersByTimeAsync(1);
    expect(killGroup.mock.calls).toEqual([
      [-4242, 'SIGTERM'],
      [-4242, 'SIGKILL']
    ]);
    expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.graceMs);
    expect(s.done).toBe(true);
    expect(s.error?.code).toBe(NPM_STALLED);
    expect(s.error?.message).toBe(
      'npm made no progress for 6 minutes, so it was stopped. Its last output: npm warn deprecated something@1.0.0 npm http fetch GET https://registry.example/a.tgz attempt 1 failed with ECONNRESET'
    );
  });

  it('counts each answered request as progress, never a failed one, and never passes request lines on', async () => {
    const lines: string[] = [];
    const p = run({ onLine: (l) => lines.push(l) });
    const s = state(p);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs - 1000);
      // Split across chunks, as a pipe can deliver it.
      child.stderr.emit('data', i === 1 ? 'npm http cache https://registry.npmjs.org/a 3ms (cache hit)\r' : 'npm http fe');
      if (i !== 1) child.stderr.emit('data', `tch GET ${i ? 302 : 200} https://registry.npmjs.org/b 120ms (cache miss)\r\n`);
    }
    expect(s.done).toBe(false);
    // Neither a failed attempt nor other output is progress: the limit still runs from the last answer.
    await vi.advanceTimersByTimeAsync(1000);
    child.stderr.emit('data', 'npm http fetch GET attempt 2 failed with ETIMEDOUT\n');
    child.stderr.emit('data', 'npm http fetch GET 500 https://registry.npmjs.org/c 9ms\n');
    child.stdout.emit('data', 'added 3 packages in 2s\n');
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs - 1001);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.error?.code).toBe(NPM_STALLED);
    expect(lines).toEqual(['added 3 packages in 2s']);
  });

  it('finishes a quiet run that ends inside the limit', async () => {
    const p = run();
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs - 1);
    child.emit('exit', 0);
    child.emit('close', 0);
    await expect(p).resolves.toBeUndefined();
  });

  it('settles a cancel even when npm ignores every signal', async () => {
    obeys = 'never';
    const ac = new AbortController();
    const p = run({ signal: ac.signal });
    const s = state(p);
    ac.abort();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.graceMs);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.graceMs);
    expect(s.error?.message).toBe('Canceled');
  });

  it('reports a cancel that comes while a stalled run is being stopped as a cancel', async () => {
    obeys = 'kill';
    const ac = new AbortController();
    const p = run({ signal: ac.signal });
    const s = state(p);
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs);
    ac.abort();
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.graceMs);
    expect(s.error?.message).toBe('Canceled');
    expect(child.kill).toHaveBeenCalledTimes(2);
  });

  it('rejects at once when cancelled before it starts, and runs nothing', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(run({ signal: ac.signal })).rejects.toThrow('Canceled');
    expect(spawned).toEqual([]);
  });

  it('ends the tree through taskkill on Windows', async () => {
    const ac = new AbortController();
    const p = run({ signal: ac.signal, platform: 'win32' });
    child.pid = 77;
    ac.abort();
    await expect(p).rejects.toThrow('Canceled');
    expect(spawned[1].command).toMatch(/taskkill\.exe$/);
    expect(spawned[1].args).toEqual(['/pid', '77', '/T', '/F']);
  });

  it('keeps only the last lines of a flood of output, and the first code npm printed', async () => {
    const p = run();
    child.stderr.emit('data', 'npm error code ENOTF');
    child.stderr.emit('data', 'OUND\nnpm error errno ENOTFOUND\n');
    for (let i = 0; i < 5000; i++) child.stderr.emit('data', `npm error line ${i} ${'x'.repeat(50)}\n`);
    child.stderr.emit('data', `npm error code E404\n${'y'.repeat(100_000)}`);
    child.stderr.emit('data', 'still the same line\n');
    child.stderr.emit('data', 'npm error A complete log of this run can be found in: /tmp/x.log');
    child.emit('exit', 1);
    child.emit('close', 1);
    const e = (await p.catch((x) => x)) as NpmError;
    expect(e.code).toBe('ENOTFOUND');
    expect(e.message.length).toBeLessThan(6 * 520);
    expect(e.message).not.toMatch(/line 4996 /);
    expect(e.message).toMatch(/line 4997 /);
    expect(e.message).toMatch(/y{500}…/);
    expect(e.message).not.toMatch(/still the same line/);
    expect(e.message).toMatch(/A complete log of this run can be found in: \/tmp\/x\.log$/);
  });

  it('waits a moment for the last output after npm exits, then concludes without close', async () => {
    const p = run();
    const s = state(p);
    child.emit('exit', 1);
    child.stderr.emit('data', 'npm error code EACCES\n');
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.drainMs - 1);
    expect(s.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.error?.code).toBe('EACCES');
    expect(s.error?.message).toBe('Installing dependencies failed (exit 1). npm error code EACCES');
  });

  it('tells an ordinary failure by what npm said of it, never by a retry before it', async () => {
    const p = run();
    child.stderr.emit(
      'data',
      'npm http fetch GET https://registry.npmjs.org/a attempt 1 failed with ECONNRESET\nnpm error code ENOSPC\nnpm error nospc no space left on device\n'
    );
    child.emit('close', 1);
    const e = (await p.catch((x) => x)) as NpmError;
    expect(e.code).toBe('ENOSPC');
    expect(e.message).toBe('Installing dependencies failed (exit 1). npm error code ENOSPC npm error nospc no space left on device');
  });

  it('never takes a run that has exited for stalled, while its last output drains', async () => {
    const p = run();
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.stallMs - 1);
    child.emit('exit', 0);
    await vi.advanceTimersByTimeAsync(NPM_LIMITS.drainMs);
    await expect(p).resolves.toBeUndefined();
    expect(child.kill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives out whole lines however the pipe splits them, and characters split across chunks whole', async () => {
    const lines: string[] = [];
    const p = run({ onLine: (l) => lines.push(l) });
    const word = Buffer.from('npm warn café ✓\r\n');
    child.stderr.emit('data', word.subarray(0, 14));
    child.stderr.emit('data', word.subarray(14, word.length - 1));
    child.stderr.emit('data', word.subarray(word.length - 1));
    child.stderr.emit('data', `${'z'.repeat(600)}\nnext\n${'w'.repeat(700)}`);
    child.stderr.emit('data', ' and more\nlast ');
    child.stderr.emit('data', Buffer.from('✓').subarray(0, 2));
    child.emit('close', 0);
    await p;
    expect(lines).toEqual(['npm warn café ✓', `${'z'.repeat(500)}…`, 'next', `${'w'.repeat(500)}…`, 'last \ufffd']);
  });

  it('fails with the error of a process that could not be started', async () => {
    const p = run();
    child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await expect(p).rejects.toThrow('spawn ENOENT');
    // On Windows the two still-opening pipes can each report a second error after the spawn failed.
    child.stdout.emit('error', new Error('read ENOTCONN'));
    child.stderr.emit('error', new Error('read ENOTCONN'));
  });
});
