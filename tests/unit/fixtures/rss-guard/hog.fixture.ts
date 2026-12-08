/**
 * A test file that holds memory until the RSS guard stops it (tests/unit/rss-guard.test.ts). It splits the memory
 * between itself and a detached child it starts, as a browser test's Chromium would, so neither process alone passes
 * the ceiling. `RSS_HOG_MB` is each one's share; the child's pid goes to `RSS_HOG_CHILD`. If no guard stops it, it
 * gives up after a few seconds and passes, which the test reads as the guard having missed it.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';

const MB = Number(process.env.RSS_HOG_MB);
const HOLD = `
  const held = [];
  for (let i = 0; i < ${MB} / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  setTimeout(() => {}, 20000);
`;

it('holds memory', async () => {
  const child = spawn(process.execPath, ['-e', HOLD], { detached: true, stdio: 'ignore' });
  child.unref();
  writeFileSync(process.env.RSS_HOG_CHILD!, String(child.pid));
  const held: Buffer[] = [];
  for (let i = 0; i < MB / 16; i++) held.push(Buffer.alloc(16 * 1024 * 1024, 1));
  await new Promise((resolve) => setTimeout(resolve, 8000));
  child.kill('SIGKILL');
  held.length = 0;
});
