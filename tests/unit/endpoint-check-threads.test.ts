/**
 * An endpoint's or a params module's code is parsed on the task threads, never on the main process (#4281): the
 * Endpoints editor's marks as it is typed, an assistant's endpoint's syntax, whether an endpoint is always prerendered,
 * and the matchers a params module defines. Each answers on a real thread (the app's pool and memory limits, its tasks
 * run from source) exactly as it does on the main process, and a check the threads refuse or fail is made here instead.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ENDPOINT_BYTES } from '../../src/shared/endpoints';
import {
  endpointCheck,
  endpointCheckBytes,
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

/** The app's runner, on real task threads, with the tasks it sent. */
function onThreads(): string[] {
  const p = createThreadPool(
    () => {
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'], env: { TSX_TSCONFIG_PATH: resolve('tsconfig.node.json') } });
      exits.push(new Promise((done) => (t as Worker).once('exit', done)));
      return t;
    },
    { size: 1 }
  );
  pool = p;
  const ran: string[] = [];
  setEndpointCheckRunner((run) => (ran.push('endpoint-check'), p.run('endpoint-check', run)));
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
    expect(ran).toHaveLength(all.length);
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
      "import { defineParams } from '@sveltejs/kit/params';\nexport const params = defineParams({ integer: (p) => Number(p) });\n"
    );
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=integer]')).toBeNull();
    expect(await endpointMatcherProblem(dir, '/api/posts/[id=slug]')).toMatch(
      /uses the matcher slug, which src\/params\/index\.ts does not define/
    );
    expect(ran).toEqual(['endpoint-check', 'endpoint-check']);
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
    for (const code of ['too-large', 'queue-full', 'stopped', 'worker-failed', 'task-failed'] as const) {
      setEndpointCheckRunner(() => Promise.reject(new ThreadTaskError(code, 'The threads could not.')));
      expect(await endpointCheck(check), code).toEqual(checkEndpointHere(check));
    }
    const own: EndpointCheckRunner = () => Promise.reject(new Error('Not a thread’s failure.'));
    setEndpointCheckRunner(own);
    await expect(endpointCheck(check)).rejects.toThrow('Not a thread’s failure.');
  });
});
