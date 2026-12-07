/**
 * A Netlify full site's server code read on task threads (#4287): the app's module-loads task on real `worker_threads`
 * with the app's own options (a 128 MB heap), run from source, through the scanner the app gives the Netlify adapter.
 * It reads every module as the main process does, in the same order, leaves the build's own bytes as they are, packages
 * byte for byte what a scan in the main process packages, refuses what it refuses, and reads a bundled chunk whose
 * whole tree would not fit in its thread.
 */
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanModuleLoads } from '../../src/main/hosting/module-loads';
import { netlifyPayload, scanBytes, scanHere, threadModuleScanner, type ModuleScanner } from '../../src/main/hosting/netlify-build';
import { HostingError } from '../../src/main/hosting/provider';
import { createThreadPool, spawnThread, THREAD_BYTE_BUDGET, type ThreadPool } from '../../src/main/thread-pool';
import { BOOT, FUNCTION, netlifyArtifact, SERVER } from './fixtures/netlify-build';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');

let pool: ThreadPool | null = null;
function threads(): { scan: ModuleScanner; spawned: () => number } {
  let spawned = 0;
  pool = createThreadPool(() => (spawned++, spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] })), { size: 2 });
  return { scan: threadModuleScanner(pool.run), spawned: () => spawned };
}

afterEach(() => {
  pool?.stop();
  pool = null;
});

const refused = async (p: Promise<unknown>): Promise<HostingError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof HostingError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('server code read on task threads', () => {
  it('reads each module as the main process does, in the same order, and leaves the build’s bytes as they are', async () => {
    const { scan, spawned } = threads();
    const sources = [
      // The order loads are named in: the last statement's first, and within each, the last found first.
      "'use strict';\nimport 'first';\n[import('left'), import('right')];\nexport * from 'mid';\nfunction f() { return import(`inner`); }\nimport 'last';\n",
      '#!/usr/bin/env node\nimport "./a.js";\n',
      // A byte-order mark is kept, as a Buffer keeps it, so a hashbang after it cannot be read here either.
      '﻿#!/usr/bin/env node\nimport "./a.js";\n',
      '﻿import "./a.js";\n',
      // An export of nothing is found only once the module has been read to its end.
      'import "./a.js";\nexport { nowhere };\n',
      'import {'
    ].map((s) => Buffer.from(s));
    // A sequence that is not UTF-8, replaced alike on both sides.
    sources.push(Buffer.concat([Buffer.from('import "./caf'), Buffer.from([0xc3, 0x28, 0xff]), Buffer.from('.js";\n')]));
    // A module big enough to have an ArrayBuffer of its own, which would move to the thread were it not copied.
    const own = Buffer.from(`import './own.js';\n${Array.from({ length: 3000 }, (_, i) => `const v${i} = ${i};\n`).join('')}`);
    sources.push(own);
    const ownCopy = Buffer.from(own);

    for (const source of sources) expect(await scan(source, undefined)).toEqual(await scanHere(source, undefined));
    expect(await scan(sources[0], undefined)).toEqual(
      ['last', 'inner', 'mid', 'right', 'left', 'first'].map((spec) => ({ spec, dynamic: !['last', 'mid', 'first'].includes(spec) }))
    );
    expect(await scan(sources[5], undefined)).toBeNull();
    expect(own.byteLength).toBe(ownCopy.byteLength);
    expect(own.equals(ownCopy)).toBe(true);
    expect(spawned()).toBeGreaterThan(0);
  });

  it('packages byte for byte what a scan in the main process packages, and refuses what it refuses', async () => {
    const { scan } = threads();
    const opts = { bootstrap: BOOT, stopped: () => undefined };
    const shared = "import process from 'node:process';\nexport const shared = () => process.env.X;\n";
    const artifact = () =>
      netlifyArtifact({
        server: {
          ...SERVER,
          'functions/second.mjs': SERVER[FUNCTION],
          'bundle/chunks/shared.js': shared,
          'bundle/sveltekit-render.mjs': `${SERVER['bundle/sveltekit-render.mjs']}import './chunks/shared.js';\n`
        },
        entries: [FUNCTION, 'functions/second.mjs']
      });
    const here = await netlifyPayload(artifact(), opts);
    const there = await netlifyPayload(artifact(), { ...opts, scanModule: scan });
    expect(there.functions.map((f) => [f.name, f.sha256, f.bytes.equals(here.functions.find((h) => h.name === f.name)!.bytes)])).toEqual(
      here.functions.map((f) => [f.name, f.sha256, true])
    );

    // Two imports that cannot land: the one named is the one the main process names.
    const bad = netlifyArtifact({
      server: { ...SERVER, 'bundle/sveltekit-render.mjs': "import 'left-pad';\nimport './gone.js';\nexport default () => null;\n" }
    });
    const hereError = await refused(netlifyPayload(bad, opts));
    const thereError = await refused(netlifyPayload(bad, { ...opts, scanModule: scan }));
    expect(thereError.message).toBe(hereError.message);
    expect(thereError.message).toMatch(/imports \.\/gone\.js \(in bundle\/sveltekit-render\.mjs\)/);
    const unreadable = netlifyArtifact({ server: { ...SERVER, 'bundle/sveltekit-render.mjs': 'import {' } });
    expect((await refused(netlifyPayload(unreadable, { ...opts, scanModule: scan }))).message).toBe(
      (await refused(netlifyPayload(unreadable, opts))).message
    );
  });

  it('reads a bundled chunk whose whole tree would not fit in its thread', async () => {
    const { scan } = threads();
    // Some 5 MB of top-level functions, the shape of a bundled server chunk: its whole tree takes some 170 MB, more
    // than a task thread's 128 MB heap, so only a read that drops each statement as it goes gets through it.
    let source = "import './first.js';\n";
    for (let i = 0; i < 40_000; i++)
      source += `function f${i}(x, y) { const z = x + y * ${i}; if (z > 3) { return [z, "s${i}", { k: z }]; } return import("./c${i % 7}.js"); }\n`;
    source += "export * from './last.js';\n";
    const bytes = Buffer.from(source);
    expect(bytes.length).toBeGreaterThan(4.5 * 1024 * 1024);
    expect(scanBytes(bytes.length)).toBeLessThanOrEqual(THREAD_BYTE_BUDGET);
    const loads = await scan(bytes, undefined);
    expect(loads).toEqual(scanModuleLoads(source));
    expect(loads).toHaveLength(40_002);
  }, 60_000);

  it('calls off a module being read when it is aborted', async () => {
    const { scan } = threads();
    const controller = new AbortController();
    const reading = scan(Buffer.from(`import './a.js';\n${'const a = [1, 2, 3];\n'.repeat(200_000)}`), controller.signal);
    controller.abort(new Error('called off'));
    await expect(reading).rejects.toThrow('called off');
    // The next module still gets read, on a thread of its own.
    expect(await scan(Buffer.from("import './b.js';"), undefined)).toEqual([{ spec: './b.js', dynamic: false }]);
  });

  it('asks for what the threads can hold, and never more', () => {
    expect(scanBytes(1024)).toBe(8 * 1024 * 1024 + 24 * 1024);
    expect(scanBytes(6 * 1024 * 1024)).toBe(THREAD_BYTE_BUDGET);
  });
});
