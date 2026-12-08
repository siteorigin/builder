/**
 * Authored Svelte code checked in the compile workers (#4280): a worker's answer is what the main process would have
 * found, with the project's answers for the code's imports taken before the check goes; a check no worker answers for
 * (one crashed, hung, refused, or was asked something it was not told) is made in the main process, so none is skipped;
 * and a change's checks go to the workers together, shared between them, and are read in the order they were asked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { CORE_TOKEN_VARS } from '@catalogue/token-reads';
import type { ComponentDefinition, PropSchema } from '@shared/types';
import * as here from '../../src/main/codecheck';
import { checkSnapshot, runCodecheckTask, withoutComments, type CodecheckAnswer, type CodecheckTask } from '../../src/main/codecheck-task';
import {
  checkSvelteSource,
  codeAxisPropProblems,
  codeContractNames,
  codeManifestProblems,
  codePropsTaken,
  compileFiles,
  inOrder,
  packManifestProblems,
  useCompileWorkers
} from '../../src/main/codecheck-offload';
import { CHECK_SIZE, CHECKS_PER_WORKER, createCompilePool, type CompilePool } from '../../src/main/compile-client';
import { compileFile, type CompileReply, type CompileRequest } from '../../src/main/compile-file';
import { svelteCompiler } from '../../src/main/lazy-packages';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => {
  useCompileWorkers(null);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  vi.restoreAllMocks();
});

type How = 'answer' | 'crash' | 'hang' | 'refuse';

/**
 * A compile worker that runs what it is sent as compile-worker.ts does, across a stand-in for the process boundary
 * (structuredClone both ways). Worker `i` of a batch answers later than worker `i + 1`, so replies come back out of order.
 */
class Worker {
  static all: Worker[] = [];
  requests: CompileRequest[] = [];
  private listeners: Record<string, Array<(m?: any) => void>> = {};
  constructor(private how: How) {
    Worker.all.push(this);
  }
  on(event: string, fn: (m?: any) => void) {
    (this.listeners[event] ??= []).push(fn);
    return this;
  }
  private emit(event: string, m?: unknown) {
    for (const fn of this.listeners[event] ?? []) fn(m);
  }
  postMessage(sent: CompileRequest) {
    const m = structuredClone(sent);
    this.requests.push(m);
    const delay = 2 + (8 - Worker.all.indexOf(this)) * 2;
    setTimeout(
      () =>
        void (async () => {
          if (this.how === 'crash') return this.emit('exit', 1);
          if (this.how === 'hang') return;
          if (this.how === 'refuse') return this.emit('message', { id: m.id, ok: false, error: 'no compiler' });
          let reply: CompileReply;
          if ('checks' in m) {
            const answers = [];
            for (const task of m.checks) answers.push(await runCodecheckTask(task));
            reply = { id: m.id, ok: true, answers };
          } else {
            let runs = 0;
            reply = {
              id: m.id,
              ok: true,
              outcomes: m.files.map(([p, s]) => compileFile(svelteCompiler().compile, p, s, () => runs++)),
              runs
            };
          }
          this.emit('message', structuredClone(reply));
        })(),
      delay
    );
  }
  kill() {
    return true;
  }
}

/** Workers of `how` (each in turn from `hows`, when given) used for the checks from now on. */
function workers(how: How | How[] = 'answer', opts: { size?: number; timeoutMs?: number } = {}): CompilePool {
  Worker.all = [];
  let n = 0;
  const pool = createCompilePool(() => new Worker(Array.isArray(how) ? how[n++ % how.length] : how), {
    size: opts.size ?? 3,
    idleMs: 60_000,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
  });
  useCompileWorkers(pool);
  return pool;
}
const checksSent = () => Worker.all.flatMap((w) => w.requests.flatMap((r) => ('checks' in r ? r.checks : [])));

const CUSTOM = 'src/lib/siteorigin/custom';
const str = (label: string, d = ''): PropSchema => ({ type: 'string', label, default: d });

/** The project a check asks about: two components, one of which fetches, and a helper on disk. */
const SIBLINGS: Record<string, string> = {
  [`${CUSTOM}/Card.svelte`]: `<script>\n\tlet { title = '' } = $props();\n</script>\n\n<h2>{title}</h2>\n`,
  [`${CUSTOM}/Fetches.svelte`]: `<script>\n\tfetch('https://example.com/data');\n</script>\n\n<p>Hi</p>\n`
};
const resolve = (p: string) => SIBLINGS[p];
const modules = (p: string) => p in SIBLINGS || p === `${CUSTOM}/util.js`;

/** Code and options the checks are held to: the assistant's policy, motion, tokens, manifests, imports and packages. */
const CASES: Array<[string, string, here.CheckOptions]> = [
  ['a network request under the strict policy', `<script>\n\tfetch('https://example.com');\n</script>\n\n<p>x</p>\n`, { strict: true }],
  [
    'an unguarded transition (a motion warning)',
    `<script>\n\timport { fly } from 'svelte/transition';\n\tlet { open = false } = $props();\n</script>\n\n{#if open}\n\t<p transition:fly={{ y: 12 }}>Hello</p>\n{/if}\n`,
    { strict: true }
  ],
  [
    'a misspelt token (an edit-distance hint)',
    `<p>Hi</p>\n\n<style>\n\tp { color: var(--so-color-brnd); }\n</style>\n`,
    { tokens: new Set(CORE_TOKEN_VARS) }
  ],
  [
    'a manifest the code disagrees with',
    `<script>\n\tlet { title = '', subtitle = '' } = $props();\n</script>\n\n<h2>{title}</h2><p>{subtitle}</p>\n`,
    { strict: true, manifest: { properties: { title: str('Title'), lead: str('Lead') } } }
  ],
  [
    'a slot the contract declares and the code never shows',
    `<script>\n\tlet { title = '' } = $props();\n</script>\n\n<h2>{title}</h2>\n`,
    { contract: { slots: { content: { label: 'Content' } } as never, parts: { root: { nodeId: 'root', label: 'Root' } } } }
  ],
  [
    'project components imported under the strict policy, one of which fetches',
    `<script>\n\timport Card from './Card.svelte';\n\timport Fetches from './Fetches.svelte';\n\timport Gone from './Gone.svelte';\n</script>\n\n<Card title="x" /><Fetches /><Gone />\n`,
    { strict: true, resolve, modules }
  ],
  [
    'files the project has and has not, by any spelling the build finds',
    `<script>\n\timport { a } from './util';\n\timport { b } from './util.js?raw';\n\timport { c } from '#lib/nowhere.js';\n\timport Card from './Card.svelte';\n</script>\n\n<Card />\n`,
    { resolve, modules }
  ],
  [
    'a package the project has, and one it has not',
    `<script>\n\timport { z } from 'zod';\n\timport { x } from 'left-pad/sub';\n</script>\n\n<p>x</p>\n`,
    { packages: new Set(['zod']) }
  ],
  [
    'a generated design a package brings',
    `<script>\n\timport Hero from '../generated/components/hero.svelte';\n\timport Other from '../generated/components/other.svelte';\n</script>\n\n<Hero /><Other />\n`,
    { strict: true, author: 'Code in a component package', generated: (p) => p.endsWith('hero.svelte'), modules: () => true }
  ],
  ['code that does not compile', `<script>\n\tlet x = ;\n</script>\n`, { strict: true }]
];

describe('a check made in a worker (#4280)', () => {
  it.each(CASES)('finds what the main process finds: %s', async (_, source, opts) => {
    const expected = await here.checkSvelteSource(source, opts);
    expect(expected.length).toBeGreaterThan(0);
    const task: CodecheckTask = structuredClone({ kind: 'check', source, opts: checkSnapshot(source, opts) });
    expect(await runCodecheckTask(task)).toEqual({ ok: true, value: expected });
  });

  it('asks the project about each path once, and nothing about code the check never follows', () => {
    const asked = vi.fn((p: string) => SIBLINGS[p]);
    const source = `<script>\n\timport Card from './Card.svelte';\n\timport Other from './Card.svelte';\n</script>\n\n<Card />\n`;
    checkSnapshot(source, { strict: true, resolve: asked });
    expect(asked.mock.calls).toEqual([[`${CUSTOM}/Card.svelte`]]);
    // Not strict: imported components are not checked in their turn, so none is looked up.
    asked.mockClear();
    checkSnapshot(source, { resolve: asked });
    expect(asked).not.toHaveBeenCalled();
  });

  it('is no answer when the check asks what it was not told, as for an import spelt with escapes', async () => {
    const source = `<script>\n\timport Fetches from '\\u002e/Fetches.svelte';\n</script>\n\n<Fetches />\n`;
    const opts = { strict: true, resolve, modules };
    const expected = await here.checkSvelteSource(source, opts);
    expect(expected.map((p) => p.message).join(' ')).toContain('uses network requests');
    expect(await runCodecheckTask({ kind: 'check', source, opts: checkSnapshot(source, opts) })).toEqual({ ok: false, why: 'incomplete' });
    // So the main process makes it, and finds the same.
    workers();
    expect(await checkSvelteSource(source, opts)).toEqual(expected);
    expect(checksSent()).toHaveLength(1);
  });

  it('is no answer when only a file the import may be goes unasked', async () => {
    // Not strict: no component is followed, so only `modules` is asked, about a path the text never names.
    const source = `<script>\n\timport { a } from '\\u002e/gone.js';\n</script>\n\n<p>{a}</p>\n`;
    const opts = { modules };
    expect((await here.checkSvelteSource(source, opts)).map((p) => p.message)).toEqual([
      expect.stringContaining('not a file in this project')
    ]);
    expect(await runCodecheckTask({ kind: 'check', source, opts: checkSnapshot(source, opts) })).toEqual({ ok: false, why: 'incomplete' });
  });

  it('asks nothing about imports in comments, nor follows a strict import back into the component itself', () => {
    const files = vi.fn((p: string) => p in SIBLINGS);
    const source = `<script>\n\t// import Old from './Old.svelte';\n\t/* import { x } from './x.js'; */\n\tconst site = 'https://example.com'; import Card from './Card.svelte';\n</script>\n\n<!-- import './gone.js' -->\n<Card />\n`;
    checkSnapshot(source, { modules: files });
    expect(files.mock.calls.map(([p]) => p)).toEqual([`${CUSTOM}/Card.svelte`]);
    // Card imports the component checked, which check() never follows back into.
    const asked = vi.fn((p: string) =>
      p === `${CUSTOM}/Card.svelte` ? `<script>\n\timport Self from './Self.svelte';\n</script>\n<Self />\n` : 'x'
    );
    const self = `<script>\n\timport Card from './Card.svelte';\n</script>\n\n<Card />\n`;
    checkSnapshot(self, { strict: true, filename: `${CUSTOM}/Self.svelte`, resolve: asked });
    expect(asked.mock.calls).toEqual([[`${CUSTOM}/Card.svelte`]]);
  });

  it('reads comments out in one pass, however many are never closed', () => {
    expect(withoutComments(`a<!-- x -->b/* y */c// z\nd 'https://e.com/f' g`)).toBe(`a b c d 'https://e.com/f' g`);
    // A start no end follows is text: what comes after it is still read.
    expect(withoutComments(`a<!-- never closed import './x.js'`)).toBe(`a<!-- never closed import './x.js'`);
    expect(withoutComments(`const marker = '<!--'; import Card from './Card.svelte'; // end`)).toBe(
      `const marker = '<!--'; import Card from './Card.svelte';  `
    );
    // An end never overlaps its start.
    expect(withoutComments(`a<!--->b-->c /*/ d */e`)).toBe('a c  e');
    const code = `<script>\n\timport Card from './Card.svelte';\n// import Old from './Old.svelte';\n\tconst s = '${'<!--/*'.repeat(13_000)}';\n</script>\n`;
    const started = performance.now();
    expect(checkSnapshot(code, { modules }).modules).toEqual([[`${CUSTOM}/Card.svelte`, true]]);
    expect(performance.now() - started).toBeLessThan(500);
    // An import after a start that never closes is still asked about.
    const after = `<script>\n\tconst marker = '<!--';\n\timport Card from './Card.svelte';\n</script>\n\n<Card />\n`;
    expect(checkSnapshot(after, { modules }).modules).toEqual([[`${CUSTOM}/Card.svelte`, true]]);
  });

  it('uses what a worker answers, and checks here an answer of the wrong shape', async () => {
    const [, source, opts] = CASES[0];
    const told: CodecheckAnswer[] = [{ ok: true, value: [{ severity: 'warning', message: 'From the worker.' }] }];
    const pool = { check: vi.fn(async () => told), compile: vi.fn(async () => ({ outcomes: [{ message: 'From the worker.' }], runs: 2 })) };
    useCompileWorkers(pool);
    expect(await checkSvelteSource(source, opts)).toEqual([{ severity: 'warning', message: 'From the worker.' }]);
    expect((await compileFiles([['a.svelte', '<p>x</p>\n']])).map((read) => read())).toEqual([{ message: 'From the worker.' }]);
    for (const wrong of [{ ok: true, value: '' }, { ok: true, value: null }, { ok: true }, null, 'yes']) {
      told[0] = wrong as unknown as CodecheckAnswer;
      expect(await checkSvelteSource(source, opts)).toEqual(await here.checkSvelteSource(source, opts));
    }
    expect(pool.check).toHaveBeenCalledTimes(6);
  });

  it('gives each other check what the main process gives', async () => {
    workers();
    const source = CASES[3][1];
    const manifest = { properties: { title: str('Title'), lead: str('Lead') } };
    const axes = { tone: { label: 'Tone', prop: 'tone', variants: { calm: { label: 'Calm' } }, default: 'calm' } } as never;
    const def = {
      id: 'c',
      componentId: 'pack.c',
      kind: 'code',
      name: 'C',
      source,
      properties: manifest.properties,
      parts: { root: { nodeId: 'root', label: 'Root' } }
    } as unknown as ComponentDefinition;
    const [names, props, held, onAxes, pack] = await Promise.all([
      codeContractNames(source),
      codePropsTaken(source, {}),
      codeManifestProblems(source, manifest, true),
      codeAxisPropProblems(source, axes),
      packManifestProblems([def])
    ]);
    expect(names).toEqual(await here.codeContractNames(source));
    expect(props).toEqual(await here.codePropsTaken(source, {}));
    expect(held).toEqual(await here.codeManifestProblems(source, manifest, true));
    expect(onAxes).toEqual(await here.codeAxisPropProblems(source, axes));
    expect(pack).toEqual(await here.packManifestProblems([def]));
    expect(pack.length).toBeGreaterThan(0);
    // Asked together, they went to the workers as one batch.
    expect(Worker.all.flatMap((w) => w.requests)).toHaveLength(1);
    expect(checksSent().map((t) => t.kind)).toEqual(['contractNames', 'propsTaken', 'manifestProblems', 'axisProblems', 'packManifest']);
  });
});

describe('checks no worker answers for (#4280)', () => {
  it.each(['crash', 'refuse', 'hang'] as const)('are made in the main process when a worker does not answer (%s)', async (how) => {
    workers(how, { timeoutMs: 50 });
    for (const [, source, opts] of CASES) expect(await checkSvelteSource(source, opts)).toEqual(await here.checkSvelteSource(source, opts));
    expect(checksSent().length).toBeGreaterThan(0);
  });

  it('are made in the main process once the workers have stopped, or when there are none', async () => {
    const pool = workers();
    pool.stop();
    const [, source, opts] = CASES[0];
    const expected = await here.checkSvelteSource(source, opts);
    expect(await checkSvelteSource(source, opts)).toEqual(expected);
    workers();
    useCompileWorkers(null);
    expect(await checkSvelteSource(source, opts)).toEqual(expected);
    expect(checksSent()).toEqual([]);
  });

  it('compile the designs a worker did not, in the main process', async () => {
    const files: Array<[string, string]> = [
      ['a.svelte', '<p>x</p>\n'],
      ['b.svelte', '<p>{</p>\n']
    ];
    const expected = files.map(([p, s]) => compileFile(svelteCompiler().compile, p, s));
    expect(expected[1]).not.toBeNull();
    for (const how of ['answer', 'crash'] as const) {
      workers(how);
      expect((await compileFiles(files)).map((read) => read())).toEqual(expected);
      expect(Worker.all.flatMap((w) => w.requests).filter((r) => 'files' in r)).toHaveLength(1);
    }
  });
});

describe('a batch of checks (#4280)', () => {
  it('is shared between the workers, each answer read back in the order asked', async () => {
    workers('answer', { size: 3 });
    const sources = Array.from({ length: CHECKS_PER_WORKER * 2 }, (_, i) =>
      i % 3 === 1 ? `<script>\n\tfetch('https://example.com/${i}');\n</script>\n\n<p>${i}</p>\n` : `<p>${i}</p>\n`
    );
    const got = await Promise.all(sources.map((s) => checkSvelteSource(s, { strict: true })));
    for (const [i, s] of sources.entries()) expect(got[i]).toEqual(await here.checkSvelteSource(s, { strict: true }));
    // Two workers, each with half the checks, in one batch each.
    expect(Worker.all.map((w) => w.requests.length)).toEqual([1, 1]);
    expect(Worker.all.map((w) => (w.requests[0] as { checks: unknown[] }).checks.length)).toEqual([CHECKS_PER_WORKER, CHECKS_PER_WORKER]);
  });

  it('keeps a few checks of ordinary code to one worker, and spreads two of large code', async () => {
    const small = (n: number) => `<p>${n}</p>\n`;
    const large = (n: number) => `<p>${n}</p>\n<!-- ${'x'.repeat(CHECK_SIZE * CHECKS_PER_WORKER)} -->\n`;
    workers('answer', { size: 3 });
    await Promise.all([small(1), small(2)].map((s) => checkSvelteSource(s)));
    expect(Worker.all).toHaveLength(1);
    workers('answer', { size: 3 });
    const got = await Promise.all([large(1), large(2)].map((s) => checkSvelteSource(s)));
    expect(got).toEqual(await Promise.all([large(1), large(2)].map((s) => here.checkSvelteSource(s))));
    expect(Worker.all.map((w) => w.requests.length)).toEqual([1, 1]);
  });

  it('read in order asks for them all at once with workers, and one at a time without', async () => {
    const asked: number[] = [];
    const each = async (n: number) => (asked.push(n), n);
    const lazy = inOrder([1, 2, 3], each);
    expect(asked).toEqual([]);
    expect(await lazy[0]()).toBe(1);
    expect(asked).toEqual([1]);
    workers();
    const eager = inOrder([1, 2, 3], each);
    expect(asked).toEqual([1, 1, 2, 3]);
    expect(await Promise.all(eager.map((e) => e()))).toEqual([1, 2, 3]);
    // A failure past the one a caller stops at goes unreported.
    const failing = inOrder([1, 2], async (n) => {
      if (n === 2) throw new Error('later');
      return n;
    });
    expect(await failing[0]()).toBe(1);
    await new Promise((r) => setTimeout(r, 5));
    // One that is read fails when it is read.
    await expect(failing[1]()).rejects.toThrow('later');
  });

  it('makes here only the checks of the items read, when the workers answer none', async () => {
    workers('crash');
    const asked = vi.fn((p: string) => SIBLINGS[p]);
    const sources = [1, 2, 3].map((n) => `<script>\n\timport Card from './Card.svelte';\n</script>\n\n<Card title="${n}" />\n`);
    const reads = inOrder(sources, (s) => checkSvelteSource(s, { strict: true, resolve: asked }));
    // Each asked about its import as it went to the workers.
    expect(asked).toHaveBeenCalledTimes(3);
    expect(await reads[0]()).toEqual(await here.checkSvelteSource(sources[0], { strict: true, resolve }));
    await new Promise((r) => setTimeout(r, 30));
    // The first was then checked here, asking again; the two never read were not.
    expect(asked).toHaveBeenCalledTimes(4);
  });
});

describe('a change of several code components checked in the workers (#4280)', () => {
  const OK = (n: number) => `<script>\n\tlet { title = 'T' } = $props();\n</script>\n\n<h2>{title} ${n}</h2>\n`;
  const FETCHES = (n: number) =>
    `<script>\n\tlet { title = 'T' } = $props();\n\tfetch('https://example.com/${n}');\n</script>\n\n<p>{title} ${n}</p>\n`;
  const create = (name: string, source: string, more: Record<string, PropSchema> = {}) => ({
    type: 'component.createCode' as const,
    name,
    source,
    properties: { title: str('Title', 'T'), ...more }
  });

  /** Apply the assistant's batch to a fresh project: the result, and the checks the workers were sent. */
  async function apply(ops: ReturnType<typeof create>[]) {
    const dir = mkdtempSync(join(tmpdir(), 'so-codecheck-offload-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
    try {
      const before = session.revision;
      const r = await session.apply({ operations: ops }, { label: 'Create', source: 'ai', codeAllowed: true });
      return { r, saved: session.revision !== before, sent: checksSent() };
    } finally {
      await session.close();
    }
  }

  it('refuses at the first component with a problem, as the main process does, with every check sent at once', async () => {
    // Twelve checks go to three workers in turn: Fourth's to the first (which answers last), Sixth's to the third.
    const ops = Array.from({ length: CHECKS_PER_WORKER * 3 }, (_, i) =>
      i === 3 ? create('Fourth', FETCHES(4)) : i === 5 ? create('Sixth', FETCHES(6)) : create(`C${i + 1}`, OK(i + 1))
    );
    const alone = await apply(ops);
    expect(alone.r.ok).toBe(false);
    expect(alone.r.error?.message).toMatch(/^The code for "Fourth" has problems: .*network requests/);
    expect(alone.saved).toBe(false);

    workers('answer', { size: 3 });
    const shared = await apply(ops);
    expect(shared.r).toEqual(alone.r);
    expect(shared.saved).toBe(false);
    // Contract names for each source, then every component's check, each batch shared between the workers.
    const checks = shared.sent.filter((t) => t.kind === 'check');
    expect(checks).toHaveLength(ops.length);
    expect(Worker.all.filter((w) => w.requests.some((r) => 'checks' in r && r.checks.some((t) => t.kind === 'check')))).toHaveLength(3);

    // One worker crashing, another refusing: the same refusal, from the checks the main process made in their place.
    workers(['answer', 'crash', 'refuse'], { size: 3 });
    const mixed = await apply(ops);
    expect(Worker.all).toHaveLength(3);
    expect(mixed.r).toEqual(alone.r);
    expect(mixed.saved).toBe(false);
  });

  it('saves a batch whose code all passes, and tells the assistant of its motion, as the main process does', async () => {
    const MOVING = `<script>\n\timport { fly } from 'svelte/transition';\n\tlet { title = 'T', open = false } = $props();\n</script>\n\n{#if open}\n\t<p transition:fly={{ y: 12 }}>{title}</p>\n{/if}\n`;
    const ops = [
      create('First', OK(1)),
      create('Moving', MOVING, { open: { type: 'boolean', label: 'Open', default: false } as PropSchema }),
      create('Third', OK(3))
    ];
    const alone = await apply(ops);
    expect(alone.r.ok).toBe(true);
    expect(alone.r.codeWarnings?.map((w) => w.code)).toEqual(['MOTION_UNGUARDED']);
    workers();
    const shared = await apply(ops);
    expect(shared.r.ok).toBe(true);
    expect(shared.saved).toBe(true);
    expect(shared.r.codeWarnings).toEqual(alone.r.codeWarnings?.map((w) => ({ ...w, definitionId: expect.any(String) })));
    expect(shared.sent.filter((t) => t.kind === 'check')).toHaveLength(3);
  });
});

describe('the compile worker given checks (#4280)', () => {
  type Port = { on: (e: 'message', cb: (ev: { data: CompileRequest }) => void) => void; postMessage: (m: unknown) => void };

  it('loads the checks with its first batch of them and answers each as the main process would', async () => {
    const replies: unknown[] = [];
    let handler: ((ev: { data: CompileRequest }) => void) | undefined;
    const own = process as unknown as { parentPort?: Port };
    own.parentPort = { on: (_e, cb) => void (handler = cb), postMessage: (m) => void replies.push(m) };
    // Its collection after each batch goes to a stand-in for node:inspector.
    const builtin = process.getBuiltinModule.bind(process);
    vi.spyOn(process, 'getBuiltinModule').mockImplementation(((id: string) =>
      id === 'node:inspector'
        ? {
            Session: class {
              connect() {}
              post() {}
            }
          }
        : builtin(id)) as typeof process.getBuiltinModule);
    vi.resetModules();
    try {
      await import('../../src/main/compile-worker');
      const [, source, opts] = CASES[5];
      const checks: CodecheckTask[] = [
        { kind: 'check', source, opts: checkSnapshot(source, opts) },
        { kind: 'contractNames', source },
        {
          kind: 'check',
          source: `<script>\n\timport X from '\\u002e/Card.svelte';\n</script>\n\n<X />\n`,
          opts: { strict: true, resolve: [] }
        }
      ];
      handler!({ data: structuredClone({ id: 1, checks }) });
      await vi.waitFor(() => expect(replies).toHaveLength(1));
      expect(replies[0]).toEqual({
        id: 1,
        ok: true,
        answers: [
          { ok: true, value: await here.checkSvelteSource(source, opts) },
          { ok: true, value: await here.codeContractNames(source) },
          { ok: false, why: 'incomplete' }
        ]
      });
      // A batch of files after it compiles with the same compiler.
      handler!({ data: { id: 2, files: [['a.svelte', '<p>{</p>\n']] } });
      await vi.waitFor(() => expect(replies).toHaveLength(2));
      expect(replies[1]).toMatchObject({
        id: 2,
        ok: true,
        runs: 1,
        outcomes: [compileFile(svelteCompiler().compile, 'a.svelte', '<p>{</p>\n')]
      });
    } finally {
      delete own.parentPort;
    }
  });
});
