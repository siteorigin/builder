/**
 * An endpoint's or a params module's code is parsed on the task threads, never on the main process (#4281): the
 * Endpoints editor's marks as it is typed, an assistant's endpoint's syntax, whether an endpoint is always prerendered,
 * and the matchers a params module defines. Each answers on a real thread (the app's pool and memory limits, its tasks
 * run from source) exactly as it does on the main process, and a check the threads refuse or fail is made here instead.
 */
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ENDPOINT_BYTES } from '../../src/shared/endpoints';
import {
  endpointCheck,
  endpointCheckBytes,
  latestEndpointDiagnostics,
  setEndpointCheckRunner,
  type EndpointCheckRunner
} from '../../src/main/project/endpoint-checks';
import { checkEndpointHere, type EndpointCheck } from '../../src/main/project/endpoint-parse';
import { endpointMatcherProblem } from '../../src/main/project/param-matchers';
import { createThreadPool, spawnThread, THREAD_BYTE_BUDGET, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';

const FIXTURE = resolve('tests/unit/fixtures/thread-tasks-worker.ts');

let pool: ThreadPool | null = null;
const exits: Array<Promise<unknown>> = [];
const dirs: string[] = [];
afterEach(async () => {
  setEndpointCheckRunner(null);
  pool?.stop();
  pool = null;
  await Promise.all(exits.splice(0));
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/**
 * The app's runner, on real task threads, with how each task the threads were sent ended: a check the threads failed
 * would still answer, made on the main process, so the threads' own answers are counted apart.
 */
function onThreads(): Array<'answered' | 'failed'> {
  const p = createThreadPool(
    () => {
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'], env: { TSX_TSCONFIG_PATH: resolve('tsconfig.node.json') } });
      exits.push(new Promise((done) => (t as Worker).once('exit', done)));
      return t;
    },
    { size: 1 }
  );
  pool = p;
  const ran: Array<'answered' | 'failed'> = [];
  setEndpointCheckRunner((run) =>
    p.run<typeof import('../../src/main/thread-tasks/endpoint-check').default>('endpoint-check', run).then(
      (a) => (ran.push('answered'), a),
      (e: unknown) => {
        ran.push('failed');
        throw e;
      }
    )
  );
  return ran;
}

const ENDPOINT =
  "import { json } from '@sveltejs/kit';\nimport { KEY, PUBLIC_MAP, MISSING } from '$app/env/private';\nimport ENV from '$app/env/public';\nexport const prerender = true as const;\nexport function GET() {\n\treturn json({ KEY, PUBLIC_MAP, MISSING, ENV, at: process.env.HOME });\n}\n";
const TEXTS = [
  ENDPOINT,
  'export const GET = (): Response => new Response();\n',
  "export function GET() {\n\treturn new Response('ok';\n}\n",
  "export const GET = (): Response => new Response('</script>');\n",
  "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({ integer: (p) => Number(p), slug: 'x' });\n",
  'export const params = { plain(p) { return p; }, __proto__: null };\n',
  "export * from './elsewhere';\n"
];
const checks = (): EndpointCheck[] =>
  TEXTS.flatMap((text) =>
    (['ts', 'js'] as const).flatMap((language): EndpointCheck[] => [
      { kind: 'diagnostics', language, text, declared: ['KEY', 'PUBLIC_MAP'] },
      { kind: 'diagnostics', language, text, declared: null },
      { kind: 'syntax', language, text },
      { kind: 'prerenders', language, text },
      { kind: 'matchers', language, text }
    ])
  );

describe('endpoint checks on the task threads', () => {
  it('answer every check exactly as the main process does, in either language', async () => {
    const ran = onThreads();
    const all = checks();
    for (const check of all)
      expect(await endpointCheck(check), `${check.kind} ${check.language}: ${check.text}`).toEqual(checkEndpointHere(check));
    expect(ran).toEqual(all.map(() => 'answered'));
    // The answers say something: a mark, a refusal, a prerendered endpoint, and a module's matchers.
    expect(await endpointCheck({ kind: 'diagnostics', language: 'js', text: TEXTS[1], declared: [] })).toEqual([
      expect.objectContaining({ line: 1, severity: 'error' })
    ]);
    expect(await endpointCheck({ kind: 'syntax', language: 'ts', text: TEXTS[3] })).toMatchObject({ ok: false, line: 1 });
    expect(await endpointCheck({ kind: 'prerenders', language: 'ts', text: ENDPOINT })).toBe(true);
    expect(await endpointCheck({ kind: 'matchers', language: 'ts', text: TEXTS[4] })).toEqual(
      new Map([
        ['integer', true],
        ['slug', false]
      ])
    );
  });

  it('look up a new route’s matchers on a thread, in the module SvelteKit would load', async () => {
    const ran = onThreads();
    const dir = await mkdtemp(join(tmpdir(), 'endpoint-check-threads-'));
    dirs.push(dir);
    await mkdir(join(dir, 'src', 'params'), { recursive: true });
    await writeFile(
      join(dir, 'src', 'params', 'index.ts'),
      // TypeScript only a TypeScript parse reads: read as JavaScript, it would say nothing of its matchers.
      "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({ integer: (p: string): number => Number(p) });\n"
    );
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=integer]')).toBeNull();
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=slug]')).toMatch(
      /uses the matcher slug, which src\/params\/index\.ts does not define/
    );
    expect(ran).toEqual(['answered', 'answered']);
    // A check called off with its run never answers.
    const stop = new AbortController();
    stop.abort(new Error('Stopped.'));
    await expect(endpointMatcherProblem(dir, '/api/posts/[id=integer]', stop.signal)).rejects.toThrow('Stopped.');
    expect(ran).toEqual(['answered', 'answered']);
  });

  it('never read or parse a params module larger than an endpoint may be, nor one reached through a link', async () => {
    const asked: unknown[] = [];
    setEndpointCheckRunner(async (run) => (asked.push(run), new Map()));
    const dir = await mkdtemp(join(tmpdir(), 'endpoint-check-threads-'));
    const elsewhere = await mkdtemp(join(tmpdir(), 'endpoint-check-elsewhere-'));
    dirs.push(dir, elsewhere);
    await mkdir(join(dir, 'src'), { recursive: true });
    const define =
      "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({ integer: (p) => Number(p) });\n";
    await writeFile(join(dir, 'src', 'params.ts'), define + `// ${'x'.repeat(MAX_ENDPOINT_BYTES)}\n`);
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=integer]')).toMatch(
      /^src\/params\.ts is larger than Builder reads to look for matchers \(512 KB\), so \/api\/posts\/\[id=integer\] cannot be checked for the matcher integer: add this endpoint by hand/
    );
    expect(asked).toEqual([]);
    // A params folder that is a link is not the site's: it is never followed.
    await rm(join(dir, 'src', 'params.ts'));
    await writeFile(join(elsewhere, 'index.ts'), define);
    await symlink(elsewhere, join(dir, 'src', 'params'), 'junction');
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=integer]')).toMatch(/the site has no params module to define it/);
    expect(asked).toEqual([]);
    // At its largest it is read and checked.
    await rm(join(dir, 'src', 'params'));
    await writeFile(join(dir, 'src', 'params.ts'), define.padEnd(MAX_ENDPOINT_BYTES, ' '));
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=integer]')).toMatch(/does not define/);
    expect(asked).toHaveLength(1);
  });

  it('reserve room for an endpoint at its largest within the pool', () => {
    expect(endpointCheckBytes(MAX_ENDPOINT_BYTES)).toBeLessThanOrEqual(THREAD_BYTE_BUDGET);
  });

  it('send the check and the memory its text may take', async () => {
    const sent: unknown[] = [];
    setEndpointCheckRunner(async (run) => {
      sent.push(run.bytes, (await run.prepare(new AbortController().signal)).value);
      return true;
    });
    expect(await endpointCheck({ kind: 'prerenders', language: 'js', text: 'é' })).toBe(true);
    expect(sent).toEqual([endpointCheckBytes(2), { kind: 'prerenders', language: 'js', text: 'é' }]);
  });

  it('are made on the main process when the threads refuse or fail them, and any other failure stands', async () => {
    const check: EndpointCheck = { kind: 'diagnostics', language: 'ts', text: TEXTS[2], declared: [] };
    for (const code of ['too-large', 'queue-full', 'stopped', 'worker-failed', 'task-failed', 'unknown-task', 'invalid-result'] as const) {
      setEndpointCheckRunner(() => Promise.reject(new ThreadTaskError(code, 'The threads could not.')));
      expect(await endpointCheck(check), code).toEqual(checkEndpointHere(check));
    }
    const own: EndpointCheckRunner = () => Promise.reject(new Error('Not a thread’s failure.'));
    setEndpointCheckRunner(own);
    await expect(endpointCheck(check)).rejects.toThrow('Not a thread’s failure.');
  });

  it('are called off with their signal, waiting or running, and never made on the main process instead', async () => {
    const check: EndpointCheck = { kind: 'syntax', language: 'js', text: 'export const a = 1;' };
    const stop = new AbortController();
    stop.abort(new Error('Stopped.'));
    let asked = 0;
    setEndpointCheckRunner(() => (asked++, Promise.reject(new ThreadTaskError('worker-failed', 'The thread stopped.'))));
    await expect(endpointCheck(check, stop.signal)).rejects.toThrow('Stopped.');
    expect(asked).toBe(0);
    const later = new AbortController();
    setEndpointCheckRunner(
      (run) =>
        new Promise((_, reject) =>
          run.signal!.addEventListener('abort', () => reject(new ThreadTaskError('stopped', 'Called off.')), { once: true })
        )
    );
    const pending = endpointCheck(check, later.signal);
    later.abort(new Error('Stopped later.'));
    await expect(pending).rejects.toThrow('Called off.');
  });
});

describe('the Endpoints editor’s checks as it is typed', () => {
  const at = (text: string): Extract<EndpointCheck, { kind: 'diagnostics' }> => ({
    kind: 'diagnostics',
    language: 'js',
    text,
    declared: []
  });

  it('keep one on the threads and the newest waiting, each replaced one answered with the newest one’s marks', async () => {
    const sent: string[] = [];
    const answers: Array<(a: unknown) => void> = [];
    setEndpointCheckRunner(async (run) => {
      const { value } = await run.prepare(new AbortController().signal);
      sent.push(value.text);
      return new Promise((answer) => answers.push(answer));
    });
    const check = latestEndpointDiagnostics();
    const first = check(at('a'));
    const replaced = [check(at('b')), check(at('c'))];
    const newest = check(at('d'));
    await expect.poll(() => sent).toEqual(['a']);
    answers[0]([{ message: 'a', line: 1, column: 0, severity: 'error' }]);
    expect(await first).toEqual([expect.objectContaining({ message: 'a' })]);
    await expect.poll(() => sent).toEqual(['a', 'd']);
    answers[1]([{ message: 'd', line: 1, column: 0, severity: 'error' }]);
    for (const p of [...replaced, newest]) expect(await p).toEqual([expect.objectContaining({ message: 'd' })]);
    // Idle again, the next check goes straight to the threads, and a failure reaches only the checks it was for.
    setEndpointCheckRunner(() => Promise.reject(new Error('Not a thread’s failure.')));
    await expect(check(at('e'))).rejects.toThrow('Not a thread’s failure.');
    setEndpointCheckRunner(null);
    expect(await check(at('export const a = 1;'))).toEqual([]);
  });
});
