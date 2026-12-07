/**
 * A build worker hands its result back before it goes (runtime/worker.ts). It used to call process.exit the moment it
 * had posted the result; on Windows the message was then still being written, and a build that had finished read as
 * one whose process exited without a word ("The production build failed. Build process exited (0)."), so exports and
 * publishes failed now and then. The editor ends the worker once it has the result; the worker only goes on its own,
 * long after.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolsRun } from '../../src/main/runtime/project-tools';

const links = vi.hoisted(() => ({ allowed: 0 }));
vi.mock('../../src/runtime/windows-links', async (real) => {
  const mod = await real<typeof import('../../src/runtime/windows-links')>();
  return {
    ...mod,
    allowLinksWithoutPrivilege: (...a: Parameters<typeof mod.allowLinksWithoutPrivilege>) => (
      links.allowed++,
      mod.allowLinksWithoutPrivilege(...a)
    )
  };
});

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe('the build worker', () => {
  it('posts its result and leaves its ending to the editor, going on its own only long after', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-build-exit-')));
    dirs.push(root);
    mkdirSync(join(root, 'siteorigin'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"name":"site","type":"module"}');
    const posted: Array<{ type: string }> = [];
    let deliver: (ev: { data: unknown }) => void = () => undefined;
    const exits: Array<number | string | null | undefined> = [];
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => void exits.push(code)) as typeof process.exit);
    const cwd = process.cwd();
    Object.defineProperty(process, 'parentPort', {
      configurable: true,
      value: { on: (_e: string, cb: typeof deliver) => (deliver = cb), postMessage: (m: (typeof posted)[number]) => posted.push(m) }
    });
    try {
      const { BUILT_EXIT_MS } = await import('../../src/runtime/worker');
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      // No Vite in this folder: the build fails, and says so, as any finished build reports.
      deliver({ data: { type: 'build', dir: root, tools: toolsRun(root) } });
      // Polled on setImmediate, which is not faked: vi.waitFor would move the faked clock on.
      for (let i = 0; i < 20_000 && !posted.some((m) => m.type === 'built'); i++) await new Promise((r) => setImmediate(r));
      expect(posted.some((m) => m.type === 'built')).toBe(true);
      // A build lets Windows' links fall back where the account may not make symbolic ones (adapter-vercel's).
      expect(links.allowed).toBe(1);
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
      expect(exits, 'no exit while the result may still be on its way').toEqual([]);
      vi.advanceTimersByTime(BUILT_EXIT_MS - 1);
      expect(exits).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(exits).toEqual([0]);
    } finally {
      process.chdir(cwd);
      delete (process as { parentPort?: unknown }).parentPort;
    }
  });
});
