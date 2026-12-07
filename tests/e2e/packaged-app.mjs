// The packaged app as the packaged smoke tests drive it (#3871). Playwright's _electron.launch attaches through Node's
// inspector (--inspect=0), which a packaged build's EnableNodeCliInspectArguments fuse turns off, so it can never
// drive the shipped binary itself. The tests check the shipped binary's fuses and app.asar hash, start it once as it
// ships (watched through Chromium's DevTools port, which no fuse covers), and drive a copy that differs from it only
// in that one fuse.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const { flipFuses, FuseV1Options, FuseVersion } = require('@electron/fuses');
const { packagedProblems } = require('../../build/fuses.cjs');

/** The bundle (macOS) or folder an executable ships in, and the executable's path inside it. */
function shippedIn(executablePath) {
  const real = realpathSync(executablePath);
  if (process.platform === 'darwin') {
    const at = real.lastIndexOf('.app/');
    assert.ok(at > 0, `${real} is inside a macOS app`);
    return { root: real.slice(0, at + 4), inside: real.slice(at + 5) };
  }
  return { root: dirname(real), inside: basename(real) };
}

/** What @electron/fuses reads the wire from: the .app on macOS, the executable elsewhere. */
const fuseTarget = (root, inside) => (process.platform === 'darwin' ? root : join(root, inside));

/** The shipped app's fuses are build/fuses.cjs's, and on macOS and Windows its embedded app.asar hash matches. */
export async function assertHardened(executablePath) {
  const { root, inside } = shippedIn(executablePath);
  assert.deepEqual(
    await packagedProblems(fuseTarget(root, inside), process.platform),
    [],
    'the packaged app carries its fuses and app.asar hash'
  );
}

/**
 * Starts the app exactly as it ships, with every fuse, and waits for its editor to show the Welcome screen, then quits
 * it. A wrong app.asar hash, or an app that needs an app folder or NODE_OPTIONS, fails here.
 */
export async function startShipped(executablePath, { args = [], env, timeoutMs = 60000 } = {}) {
  const child = spawn(executablePath, ['--remote-debugging-port=0', ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  try {
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`the shipped app opened no DevTools port within ${timeoutMs / 1000}s: ${stderr.slice(-2000)}`)),
        timeoutMs
      );
      child.stderr.on('data', (d) => {
        stderr += d;
        // The whole line: a chunk can end part way through the address.
        const found = /DevTools listening on (ws:\/\/\S+)\r?\n/.exec(stderr);
        if (found) {
          clearTimeout(timer);
          resolve(found[1]);
        }
      });
      child.once(
        'exit',
        (code, signal) => (clearTimeout(timer), reject(new Error(`the shipped app exited (${code ?? signal}): ${stderr.slice(-2000)}`)))
      );
      child.once('error', (e) => (clearTimeout(timer), reject(e)));
    });
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const pages = browser.contexts().flatMap((c) => c.pages());
        const editor = pages.find((p) => p.url().startsWith('app://editor'));
        if (editor) {
          await editor.waitForSelector('.welcome', { timeout: Math.max(1000, deadline - Date.now()) });
          return;
        }
        assert.ok(Date.now() < deadline, `the shipped app opened its editor (pages: ${pages.map((p) => p.url()).join(', ') || 'none'})`);
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      await browser.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill();
      const forced = setTimeout(() => child.kill('SIGKILL'), 10000);
      await gone;
      clearTimeout(forced);
    }
  }
}

/**
 * A copy of the packaged app in `dir` with Node's inspector arguments allowed, so Playwright can drive it: the shipped
 * app in every other byte, re-signed ad hoc on macOS (keeping its entitlements and hardened runtime). Returns the
 * copy's executable.
 */
export async function inspectableCopy(executablePath, dir) {
  const { root, inside } = shippedIn(executablePath);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const copy = join(dir, basename(root));
  // ditto keeps a bundle's links, modes and extended attributes as codesign expects them.
  if (process.platform === 'darwin') execFileSync('/usr/bin/ditto', [root, copy]);
  else cpSync(root, copy, { recursive: true, verbatimSymlinks: true });
  await flipFuses(fuseTarget(copy, inside), {
    version: FuseVersion.V1,
    [FuseV1Options.EnableNodeCliInspectArguments]: true,
    resetAdHocDarwinSignature: process.platform === 'darwin'
  });
  if (process.platform === 'darwin') execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', copy]);
  return join(copy, inside);
}
