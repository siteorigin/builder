/**
 * The export preview's listener (src/main/static-preview.ts): a request that fails past what it answers is ended, so the
 * browser hears the connection close instead of waiting for an answer that never comes.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lstat = vi.hoisted(() => ({ fails: false, failed: [] as string[] }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const lstatSync = ((...args: Parameters<typeof real.lstatSync>) => {
    if (lstat.fails) {
      lstat.failed.push(String(args[0]));
      throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
    }
    return real.lstatSync(...args);
  }) as typeof real.lstatSync;
  return { ...real, lstatSync, default: { ...real, lstatSync } };
});

const { StaticPreviews } = await import('../../src/main/static-preview');

describe('the export preview, when answering fails part way', () => {
  it('ends the request whose not-found page went missing as it was read, and goes on serving', async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-static-fail-'));
    writeFileSync(join(root, 'index.html'), '<h1>Home</h1>');
    writeFileSync(join(root, '404.html'), '<h1>Not here</h1>');
    const previews = new StaticPreviews();
    try {
      const url = await previews.serve(root);
      // As it is: the site's own not-found page answers the missing address.
      const missing = await fetch(new URL('missing/', url), { signal: AbortSignal.timeout(5_000) });
      expect(missing.status).toBe(404);
      expect(await missing.text()).toBe('<h1>Not here</h1>');
      // The not-found page is there when looked for, and gone by the time it is checked.
      lstat.fails = true;
      const failure = await fetch(new URL('missing/', url), { signal: AbortSignal.timeout(5_000) }).then(
        () => null,
        (e: Error) => e
      );
      lstat.fails = false;
      expect(lstat.failed).toEqual([join(root, '404.html')]);
      // The connection closed (fetch's TypeError, from the socket), rather than the request timing out waiting.
      expect(failure?.name).toBe('TypeError');
      expect(String((failure as Error & { cause?: unknown }).cause)).toMatch(/socket|closed|terminated/i);
      const home = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      expect(home.status).toBe(200);
      expect(await home.text()).toBe('<h1>Home</h1>');
    } finally {
      lstat.fails = false;
      previews.stopAll();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
