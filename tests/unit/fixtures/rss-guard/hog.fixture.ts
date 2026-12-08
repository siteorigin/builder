/**
 * A test file that holds memory until the RSS guard stops it (tests/unit/rss-guard.test.ts). It splits the memory
 * between itself and a detached child it starts, as a browser test's Chromium would, so neither process alone passes
 * the ceiling. `RSS_HOG_MB` is each one's share; the child's pid goes to `RSS_HOG_CHILD`, and `<that>.ready` appears
 * once its share is held.
 * Both then hold for a few seconds; if no guard stops them, the file passes, which the test reads as the guard having
 * missed it.
 */
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';

const MB = Number(process.env.RSS_HOG_MB);
const PID_FILE = process.env.RSS_HOG_CHILD!;
const READY = `${PID_FILE}.ready`;
// The child gives up on its own after a minute, so a failed run leaves nothing behind for long.
const HOLD = `
  const held = [];
  for (let i = 0; i < ${MB} / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  require('node:fs').writeFileSync(${JSON.stringify(READY)}, '');
  setTimeout(() => {}, 60000);
`;

it('holds memory', async () => {
  const child = spawn(process.execPath, ['-e', HOLD], { detached: true, stdio: 'ignore' });
  child.unref();
  // Named before either allocates, so the test can find the child however soon the guard acts.
  writeFileSync(PID_FILE, String(child.pid));
  const held: Buffer[] = [];
  for (let i = 0; i < MB / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  while (!existsSync(READY)) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 8000));
  child.kill('SIGKILL');
  held.length = 0;
});
