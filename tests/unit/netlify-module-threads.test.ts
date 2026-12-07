/**
 * A Netlify full site's server code read on task threads (#4287): the app's module-loads task on real `worker_threads`
 * with the app's own options (a 128 MB heap), run from source, through the scanner the app gives the Netlify adapter.
 * It reads every module as the main process does, in the same order, leaves the build's own bytes as they are, packages
 * byte for byte what a scan in the main process packages, and refuses what it refuses. A bundled chunk is read there a
 * statement at a time; a statement or a module too large for a thread is read in the main process, as it always was,
 * never by running a thread out of memory.
 */
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  netlifyPayload,
  scanBytes,
  scanHere,
  THREAD_SCAN_MAX,
  threadModuleScanner,
  type ModuleScanner
} from '../../src/main/hosting/netlify-build';
import { HostingError } from '../../src/main/hosting/provider';
import { createThreadPool, spawnThread, THREAD_BYTE_BUDGET, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';
import { BOOT, FUNCTION, netlifyArtifact, SERVER } from './fixtures/netlify-build';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');

/** What the pool was asked for and answered, one entry for each module sent to it. */
interface Asked {
  bytes: number;
  answer: unknown;
}

let pool: ThreadPool | null = null;
function threads(): { scan: ModuleScanner; spawned: () => number; asked: Asked[] } {
  let spawned = 0;
  const asked: Asked[] = [];
  const p = createThreadPool(() => (spawned++, spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] })), { size: 2 });
  pool = p;
  const run: ThreadPool['run'] = (task, r) => {
    const entry: Asked = { bytes: r.bytes, answer: undefined };
    asked.push(entry);
    return p.run(task, r).then(
      (output) => ((entry.answer = output), output),
      (error: unknown) => {
        entry.answer = error instanceof ThreadTaskError ? error.code : 'rejected';
        throw error;
      }
    );
  };
  return { scan: threadModuleScanner(run), spawned: () => spawned, asked };
}

afterEach(() => {
  pool?.stop();
  pool = null;
});

/** Some 3 MB of top-level functions, the shape of a bundled server chunk; its whole tree takes some 100 MB. */
function bundledChunk(): string {
  let source = "import './first.js';\n";
  for (let i = 0; i < 24_000; i++)
    source += `function f${i}(x, y) { const z = x + y * ${i}; if (z > 3) { return [z, "s${i}", { k: z }]; } return import("./c${i % 7}.js"); }\n`;
  return `${source}export * from './last.js';\n`;
}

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
    const { scan, spawned, asked } = threads();
    const sources = [
      // The order loads are named in: the last statement's first, and within each, the last found first.
      "'use strict';\nimport 'first';\n[import('left'), import('right')];\nexport * from 'mid';\nfunction f() { return import(`inner`); }\nimport 'last';\n",
      '#!/usr/bin/env node\nimport "./a.js";\n',
      // A byte-order mark is kept, as a Buffer keeps it, so a hashbang after it cannot be read here either.
      '\ufeff#!/usr/bin/env node\nimport "./a.js";\n',
      '\ufeffimport "./a.js";\n',
      // An export of nothing is found only once the module has been read to its end.
      'import "./a.js";\nexport { nowhere };\n',
      'import {',
      ''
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
    // Every module went to a thread, each asking for what its read takes.
    expect(asked.map((a) => a.bytes)).toEqual([...sources, sources[0], sources[5]].map((b) => scanBytes(b.length)));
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

  it('reads a bundled chunk in a thread, a statement at a time', async () => {
    const { scan, asked } = threads();
    const bytes = Buffer.from(bundledChunk());
    expect(bytes.length).toBeGreaterThan(2.5 * 1024 * 1024);
    expect(bytes.length).toBeLessThanOrEqual(THREAD_SCAN_MAX);
    const loads = await scan(bytes, undefined);
    expect(loads).toEqual(await scanHere(bytes, undefined));
    expect(loads).toHaveLength(24_002);
    // Read in the thread, not handed back.
    expect(asked).toHaveLength(1);
    expect(asked[0].answer).toEqual({ loads });
  }, 60_000);

  it('reads a statement too large for a thread in the main process, the thread left running', async () => {
    const { scan, spawned, asked } = threads();
    // One statement of a million values: 2 MB, and a tree of some 100 MB, most of a thread's heap.
    const bytes = Buffer.from(`import './a.js';\nexport default [${'0,'.repeat(1_000_000)}];\n`);
    expect(bytes.length).toBeLessThanOrEqual(THREAD_SCAN_MAX);
    expect(await scan(bytes, undefined)).toEqual([{ spec: './a.js', dynamic: false }]);
    expect(asked.map((a) => a.answer)).toEqual([{ tooLarge: true }]);
    // The thread stopped short of its memory, so it is still there for the next module.
    expect(await scan(Buffer.from("import './b.js';"), undefined)).toEqual([{ spec: './b.js', dynamic: false }]);
    expect(spawned()).toBe(1);
  }, 60_000);

  it('reads a module larger than a thread reads in the main process, with no thread asked', async () => {
    const { scan, spawned, asked } = threads();
    // Imports a thread could not hold the loads of, were the module larger still.
    const bytes = Buffer.from(`${"import './a.js';\n".repeat(200_000)}import './b.js';\n`);
    expect(bytes.length).toBeGreaterThan(THREAD_SCAN_MAX);
    const loads = await scan(bytes, undefined);
    expect(loads).toEqual(await scanHere(bytes, undefined));
    expect(loads?.[0]).toEqual({ spec: './b.js', dynamic: false });
    expect(asked).toEqual([]);
    expect(spawned()).toBe(0);
  }, 60_000);

  it('calls off a module being read when it is aborted', async () => {
    const { scan } = threads();
    const controller = new AbortController();
    const reading = scan(Buffer.from(bundledChunk()), controller.signal);
    // Called off once the module has gone to its thread, or while it is on its way.
    setTimeout(() => controller.abort(new Error('called off')), 50);
    await expect(reading).rejects.toThrow('called off');
    // The next module still gets read.
    expect(await scan(Buffer.from("import './b.js';"), undefined)).toEqual([{ spec: './b.js', dynamic: false }]);
    // A module larger than a thread reads is not read here once the read is called off.
    const late = new AbortController();
    late.abort(new Error('called off'));
    await expect(scan(Buffer.from(`// ${'x'.repeat(THREAD_SCAN_MAX)}`), late.signal)).rejects.toThrow('called off');
  }, 60_000);

  it('asks for what reading a module takes in a thread, which the threads always have', () => {
    expect(scanBytes(0)).toBe(56 * 1024 * 1024);
    expect(scanBytes(1024)).toBe(56 * 1024 * 1024 + 3 * 1024);
    expect(scanBytes(THREAD_SCAN_MAX)).toBeLessThanOrEqual(THREAD_BYTE_BUDGET);
  });
});
