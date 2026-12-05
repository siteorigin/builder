import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Plugin } from 'vite';
import { createTimer, formatMs, formatParts } from '../../src/runtime/create-timing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('where creating the preview server spends its time (#3416)', () => {
  it('names each part of a real createServer, with the slow one timed in the worker', async () => {
    const root = mkdtempSync(join(tmpdir(), 'create-timing-'));
    dirs.push(root);
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>t</title>');
    const said: string[] = [];
    const timer = createTimer((m) => said.push(m));
    // A plugin whose config hook is slow, as SvelteKit's sync can be, and whose configureServer hook takes a while.
    const slow: Plugin = {
      name: 'slow',
      config: async () => {
        await sleep(150);
      },
      configureServer: async () => {
        await sleep(60);
      }
    };
    const server = await createServer({ root, configFile: false, logLevel: 'silent', plugins: [...timer.plugins, slow], server: { middlewareMode: true, ws: false } });
    const parts = timer.done();
    await server.close();
    expect(parts.map((p) => p.part)).toEqual(['config file', 'config hooks', 'resolving config', 'server setup', 'configureServer hooks', 'finishing']);
    const ms = Object.fromEntries(parts.map((p) => [p.part, p.ms]));
    expect(ms['config hooks']).toBeGreaterThanOrEqual(140);
    expect(ms['configureServer hooks']).toBeGreaterThanOrEqual(50);
    // The slow part is the slowest, not counted with its neighbours.
    expect(ms['config file']).toBeLessThan(140);
    expect(ms['resolving config']).toBeLessThan(140);
    // Each part is said as it begins, with how long the one before took: a part that never ends is the last said.
    expect(said[0]).toBe('creating the server: loading the config file');
    expect(said[1]).toMatch(/^creating the server: running the plugins’ config hooks \(config file took \d+ ms\)$/);
    expect(said[2]).toMatch(/^creating the server: resolving the config \(config hooks took (1[4-9]\d|[2-9]\d\d|\d{4,}) ms\)$/);
    expect(said.slice(3).map((m) => m.split(' (')[0])).toEqual([
      'creating the server: setting up the watcher and environments',
      'creating the server: running the plugins’ configureServer hooks',
      'creating the server: finishing the server'
    ]);
  });

  it('counts a part whose marker never came with the one before, and a marker reached again changes nothing', () => {
    let t = 0;
    const said: string[] = [];
    const timer = createTimer((m) => said.push(m), () => t);
    const [first, last] = timer.plugins as Array<{ config: { handler: () => void }; configResolved?: { handler: () => void }; configureServer: { handler: () => void } }>;
    t = 100;
    first.config.handler();
    t = 300;
    // No “config hooks done” marker: the config hooks run on into the server's setup.
    first.configResolved!.handler();
    t = 350;
    first.config.handler();
    last.config.handler();
    t = 400;
    last.configureServer.handler();
    t = 410;
    expect(timer.done()).toEqual([
      { part: 'config file', ms: 100 },
      { part: 'config hooks', ms: 200 },
      { part: 'server setup', ms: 100 },
      { part: 'finishing', ms: 10 }
    ]);
    expect(said).toHaveLength(4);
  });

  it('formats the parts for a log line', () => {
    expect(formatMs(412.4)).toBe('412 ms');
    expect(formatMs(26_140)).toBe('26.1 s');
    expect(formatParts([{ part: 'config file', ms: 412 }, { part: 'config hooks', ms: 26_140 }])).toBe('config file 412 ms, config hooks 26.1 s');
  });
});
