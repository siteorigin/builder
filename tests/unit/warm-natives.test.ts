/**
 * The process that loads a new project's native modules once (macOS) is a real script, run here in Node as the app runs
 * it in Electron, with each load held until the test lets it go (`<module>.go`), as one waiting on macOS's check of a new
 * binary is. An app that dies meanwhile (crashed, so nothing kills it) must not leave it loading the rest.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir() }, utilityProcess: {} }));

const { WARM_NATIVES } = await import('../../src/main/runtime/manager');

/** Whether `pid` is a live process. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Loaded first by the script: each native load is logged, and waits for its `.go` file, then fails as a bad module does. */
const HELD_LOADS = `const fs = require('node:fs');
process.dlopen = (_module, file) => {
  fs.appendFileSync(process.env.WARM_LOG, require('node:path').basename(file) + '\\n');
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(file + '.go')) Atomics.wait(wait, 0, 0, 20);
  throw new Error('not a native module');
};`;

/**
 * A stand-in for the app: it starts the script as the app does (its own pid last), gives it `files` to load from `root`,
 * prints the script's pid, and stays until told to exit.
 */
const APP = `const { spawn } = require('node:child_process');
const [script, root, files] = JSON.parse(process.env.WARM_TEST);
const child = spawn(process.execPath, ['-e', script, String(process.pid)], { stdio: ['pipe', 'ignore', 'inherit'] });
child.stdin.on('error', () => undefined);
child.stdin.write(JSON.stringify({ root, files }) + '\\n');
process.stdout.write(String(child.pid) + '\\n');
process.stdin.on('data', () => process.exit(0));`;

describe('the process loading native modules', () => {
  let dir = '';
  let warming = 0;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'so-warm-natives-'));
  });
  afterEach(() => {
    if (warming && alive(warming)) process.kill(warming, 'SIGKILL');
    warming = 0;
    rmSync(dir, { recursive: true, force: true });
  });
  const loaded = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean) : []);

  it('stops before its next load once the app is gone, rather than loading on as an orphan', async () => {
    const files = ['first.node', 'stuck.node', 'never.node'];
    for (const f of files) writeFileSync(join(dir, f), '');
    writeFileSync(join(dir, 'held-loads.js'), HELD_LOADS);
    const env = { ...process.env, NODE_OPTIONS: `--require=${join(dir, 'held-loads.js')}`, WARM_LOG: join(dir, 'log'), WARM_TEST: JSON.stringify([WARM_NATIVES, dir, files]) };
    const app = spawn(process.execPath, ['-e', APP], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    warming = await new Promise<number>((resolve, reject) => {
      app.stdout.once('data', (d: Buffer) => resolve(Number(String(d).trim())));
      app.once('error', reject);
    });
    // Loading with its app running, it goes on to the next module.
    await vi.waitFor(() => expect(loaded()).toEqual(['first.node']), { timeout: 10_000, interval: 20 });
    writeFileSync(join(dir, 'first.node.go'), '');
    await vi.waitFor(() => expect(loaded()).toEqual(['first.node', 'stuck.node']), { timeout: 10_000, interval: 20 });
    // The app dies while that load waits (a crash: nothing kills the script).
    const gone = new Promise((r) => app.once('exit', r));
    app.stdin.write('exit\n');
    await gone;
    // Once that load is let go, it stops, rather than waiting on the last one for ever.
    writeFileSync(join(dir, 'stuck.node.go'), '');
    await vi.waitFor(() => expect(alive(warming)).toBe(false), { timeout: 10_000, interval: 50 });
    expect(loaded()).toEqual(['first.node', 'stuck.node']);
  });
});
