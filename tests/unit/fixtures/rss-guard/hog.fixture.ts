/**
 * A test file that holds memory until the RSS guard stops it (tests/unit/rss-guard.test.ts). It splits the memory
 * between itself and a detached child it starts, as a browser test's Chromium would, so neither process alone passes
 * the ceiling. `RSS_HOG_MB` is each one's share; the child writes its pid to `RSS_HOG_CHILD` once its share is held.
 * Both then hold for a few seconds; if no guard stops them, the file passes, which the test reads as the guard having
 * missed it.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { it } from 'vitest';

const MB = Number(process.env.RSS_HOG_MB);
const READY = process.env.RSS_HOG_CHILD!;
// The child gives up on its own after a minute, so a failed run leaves nothing behind for long.
const HOLD = `
  const held = [];
  for (let i = 0; i < ${MB} / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  require('node:fs').writeFileSync(${JSON.stringify(READY)}, String(process.pid));
  setTimeout(() => {}, 60000);
`;

it('holds memory', async () => {
  const child = spawn(process.execPath, ['-e', HOLD], { detached: true, stdio: 'ignore' });
  child.unref();
  const held: Buffer[] = [];
  for (let i = 0; i < MB / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  while (!existsSync(READY)) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 8000));
  child.kill('SIGKILL');
  held.length = 0;
});
