import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, resolveConfig, type Plugin } from 'vite';
import { createTimer, formatMs, formatParts } from '../../src/runtime/create-timing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('where creating the preview server spends its time (#3416)', () => {
  it('names each part of creating a real server as the worker does it, with the slow ones timed apart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'create-timing-'));
    dirs.push(root);
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>t</title>');
    const said: string[] = [];
    const timer = createTimer((m) => said.push(m));
    let configs = 0;
    // A plugin slow in each hook: a config hook (SvelteKit's sync can be), a configResolved hook Vite waits for with the
    // others at once, a configureServer hook, and the callback that returns, run as the middleware is installed.
    const slow: Plugin = {
      name: 'slow',
      config: async () => {
        configs++;
        await sleep(300);
      },
      configResolved: async () => {
        await sleep(400);
      },
      configureServer: async () => {
        await sleep(60);
        return () => {
          const until = performance.now() + 40;
          while (performance.now() < until);
        };
      }
    };
    const resolved = await resolveConfig(
      { root, configFile: false, logLevel: 'silent', plugins: [...timer.plugins, slow], server: { port: 0, ws: false } },
      'serve'
    );
    timer.resolved();
    const server = await createServer(resolved);
    const parts = timer.done();
    try {
      expect(configs).toBe(1);
      expect(parts.map((p) => p.part)).toEqual([
        'config load',
        'config hooks',
        'resolving config',
        'server setup',
        'configureServer hooks',
        'finishing'
      ]);
      const ms = Object.fromEntries(parts.map((p) => [p.part, p.ms]));
      expect(ms['config hooks']).toBeGreaterThanOrEqual(290);
      // The configResolved wait is the config's resolution, not the server's setup after it.
      expect(ms['resolving config']).toBeGreaterThanOrEqual(390);
      expect(ms['server setup']).toBeLessThan(ms['resolving config'] - 100);
      expect(ms['configureServer hooks']).toBeGreaterThanOrEqual(50);
      expect(ms.finishing).toBeGreaterThanOrEqual(35);
      expect(ms['config load']).toBeLessThan(ms['config hooks'] - 100);
      // Each part is said as it begins, with how long the one before took: a part that never ends is the last said.
      expect(said[0]).toBe('creating the server: loading the config file and running the plugins’ earliest config hooks');
      expect(said[1]).toMatch(/^creating the server: running the plugins’ config hooks \(config load took \d+ ms\)$/);
      expect(said[2]).toMatch(
        /^creating the server: resolving the config and running its configResolved hooks \(config hooks took (29\d|[3-9]\d\d|\d{4,}) ms\)$/
      );
      expect(said.slice(3).map((m) => m.split(' (')[0])).toEqual([
        'creating the server: setting up the watcher and environments',
        'creating the server: running the plugins’ configureServer hooks',
        'creating the server: installing the server’s middleware'
      ]);
      // A restart Vite makes itself runs the hooks again: nothing more is timed or said.
      await server.restart();
      expect(configs).toBe(2);
      expect(said).toHaveLength(6);
      expect(timer.done()).toEqual(parts);
    } finally {
      await server.close();
    }
  });

  it('counts a part whose marker never came with the one before, and a marker reached again changes nothing', () => {
    let t = 0;
    const said: string[] = [];
    const timer = createTimer(
      (m) => said.push(m),
      () => t
    );
    const [first, last] = timer.plugins as unknown as Array<{ config: { handler: () => void }; configureServer: { handler: () => void } }>;
    t = 100;
    first.config.handler();
    t = 300;
    // No “config hooks done” marker: the config hooks run on into the resolution.
    timer.resolved();
    t = 350;
    first.config.handler();
    last.config.handler();
    t = 400;
    last.configureServer.handler();
    t = 410;
    expect(timer.done()).toEqual([
      { part: 'config load', ms: 100 },
      { part: 'config hooks', ms: 200 },
      { part: 'server setup', ms: 100 },
      { part: 'finishing', ms: 10 }
    ]);
    expect(said).toHaveLength(4);
  });

  it('marks nothing once done, as when creating the server failed', () => {
    let t = 0;
    const said: string[] = [];
    const timer = createTimer(
      (m) => said.push(m),
      () => t
    );
    const [first] = timer.plugins as unknown as Array<{ config: { handler: () => void } }>;
    t = 50;
    expect(timer.done()).toEqual([{ part: 'config load', ms: 50 }]);
    t = 80;
    first.config.handler();
    timer.resolved();
    expect(said).toEqual(['creating the server: loading the config file and running the plugins’ earliest config hooks']);
    expect(timer.done()).toEqual([{ part: 'config load', ms: 50 }]);
  });

  it('formats the parts for a log line', () => {
    expect(formatMs(412.6)).toBe('413 ms');
    expect(formatMs(999)).toBe('999 ms');
    expect(formatMs(26_140)).toBe('26.1 s');
    expect(
      formatParts([
        { part: 'config load', ms: 412 },
        { part: 'config hooks', ms: 26_140 }
      ])
    ).toBe('config load 412 ms, config hooks 26.1 s');
  });
});
