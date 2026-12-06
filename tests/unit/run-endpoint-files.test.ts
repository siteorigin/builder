/**
 * An AI run's endpoint files (#1974): the site's API endpoints and variable declarations a run writes besides its
 * documents are its History step's, with its documents. Undo takes them back and Redo puts them back, in the same
 * journaled change as the documents and the undo position; a rollback and a crash recovery take them back; and a file
 * the author changed meanwhile (in the Endpoints panel, say) is never overwritten: it is left as it is and named.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';

/** A hook run as each run file is about to be put in place: a crash or another editor's save, at that moment. */
const fault = vi.hoisted(() => ({ beforePut: null as null | ((path: string) => void) }));
vi.mock('../../src/main/project/run-files', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/main/project/run-files')>();
  return {
    ...mod,
    putRunFile: async (dir: string, path: string, expected: string | null, next: string | null) => {
      fault.beforePut?.(path);
      return mod.putRunFile(dir, path, expected, next);
    }
  };
});

const { ProjectSession } = await import('../../src/main/project/session');
type Session = InstanceType<typeof ProjectSession>;

const dirs: string[] = [];
const open: Session[] = [];
afterEach(async () => {
  fault.beforePut = null;
  vi.restoreAllMocks();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-run-files-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Lead site', false));
  open.push(s);
  return { dir, s };
}
async function reopen(dir: string) {
  const s = await ProjectSession.open(dir, 'test');
  open.push(s);
  return s;
}

const LEAD = 'src/routes/api/lead/+server.ts';
const QUOTE = 'src/routes/api/quote/+server.js';
const at = (dir: string, rel: string) => join(dir, rel);
const has = (dir: string, rel: string) => existsSync(at(dir, rel));
const text = (dir: string, rel: string) => readFileSync(at(dir, rel), 'utf8');
const put = (dir: string, rel: string, t: string) => {
  mkdirSync(dirname(at(dir, rel)), { recursive: true });
  writeFileSync(at(dir, rel), t);
};
/** History as the session holds it, with each step's files. */
const historyOf = (s: Session) =>
  (
    s as unknown as {
      history: {
        cursor: number;
        entries: Array<{
          id: string;
          runId?: string;
          docs: Record<string, unknown>;
          files?: Record<string, { before: string | null; after: string | null }>;
        }>;
      };
    }
  ).history;
const markerFiles = (dir: string) =>
  Object.keys(
    (JSON.parse(readFileSync(at(dir, '.siteorigin/sessions/active-run.json'), 'utf8')) as { files?: Record<string, unknown> }).files ?? {}
  );
const rename = (s: Session, runId: string, name: string) =>
  s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'AI', source: 'ai', runId, history: false });

describe('an AI run’s endpoint files', () => {
  it('are one History step with its documents: Undo takes them all back, Redo puts them back', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_lead');
    expect((await rename(s, 'run_lead', 'Solar leads')).ok).toBe(true);
    expect(
      await s.writeRunFiles('run_lead', [{ path: LEAD, expected: null, next: 'export const POST = () => new Response("ok");\n' }])
    ).toEqual({ ok: true });
    expect(
      await s.writeRunFiles('run_lead', [
        { path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' },
        { path: ENV_DECLARATIONS_FILE, expected: null, next: ENV_DECLARATIONS }
      ])
    ).toEqual({ ok: true });
    expect(await s.completeRun('AI: Solar lead endpoint')).toBe(true);
    const step = historyOf(s).entries.at(-1)!;
    expect(step.runId).toBe('run_lead');
    expect(Object.keys(step.files ?? {}).sort()).toEqual([LEAD, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE].sort());
    expect(Object.keys(step.docs)).toContain('siteorigin/site.json');

    const events: string[][] = [];
    s.on('run-files', (paths: string[]) => events.push(paths));
    expect((await s.undoGroup('run_lead')).ok).toBe(true);
    expect(s.state.site.name).toBe('Lead site');
    for (const f of [LEAD, ENV_NAMES_FILE, ENV_DECLARATIONS_FILE]) expect(has(dir, f), f).toBe(false);
    // The endpoint's folders go with it, once empty.
    expect(has(dir, 'src/routes/api/lead')).toBe(false);
    expect(events.at(-1)?.sort()).toEqual([LEAD, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE].sort());

    expect((await s.redo()).ok).toBe(true);
    expect(s.state.site.name).toBe('Solar leads');
    expect(text(dir, LEAD)).toContain('POST');
    expect(text(dir, ENV_NAMES_FILE)).toBe('["CRM_URL"]\n');
    expect(text(dir, ENV_DECLARATIONS_FILE)).toBe(ENV_DECLARATIONS);
  });

  it('make a History step of their own when the run changed no document, and none when they end as they began', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'v1');
    await s.beginRun('run_quote');
    expect(s.runChanged()).toBe(false);
    expect(await s.writeRunFiles('run_quote', [{ path: QUOTE, expected: 'v1', next: 'v2' }])).toEqual({ ok: true });
    expect(s.runChanged()).toBe(true);
    expect(await s.completeRun('AI: quote v2')).toBe(true);
    expect(historyOf(s).entries.at(-1)?.docs).toEqual({});
    expect((await s.undoGroup('run_quote')).ok).toBe(true);
    expect(text(dir, QUOTE)).toBe('v1');
    expect((await s.redo()).ok).toBe(true);
    expect(text(dir, QUOTE)).toBe('v2');

    // Changed and changed back: nothing to record.
    const steps = historyOf(s).entries.length;
    await s.beginRun('run_back');
    await s.writeRunFiles('run_back', [{ path: QUOTE, expected: 'v2', next: 'v3' }]);
    await s.writeRunFiles('run_back', [{ path: QUOTE, expected: 'v3', next: 'v2' }]);
    expect(s.runChanged()).toBe(false);
    expect(await s.completeRun('AI: nothing')).toBe(false);
    expect(historyOf(s).entries.length).toBe(steps);
  });

  it('let a run go on from its own last version, and take every version back to the first', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'v1');
    await s.beginRun('run_more');
    await s.writeRunFiles('run_more', [{ path: QUOTE, expected: 'v1', next: 'ai one' }]);
    expect(await s.writeRunFiles('run_more', [{ path: QUOTE, expected: 'ai one', next: 'ai two' }])).toEqual({ ok: true });
    await s.completeRun('AI: quote twice');
    expect(historyOf(s).entries.at(-1)?.files?.[QUOTE]).toBeDefined();
    expect((await s.undo()).ok).toBe(true);
    expect(text(dir, QUOTE)).toBe('v1');
    expect((await s.redo()).ok).toBe(true);
    expect(text(dir, QUOTE)).toBe('ai two');

    // Stopped while the file still holds an earlier version the run wrote: that is the run's too.
    await s.beginRun('run_earlier');
    await s.writeRunFiles('run_earlier', [{ path: QUOTE, expected: 'ai two', next: 'ai three' }]);
    await s.writeRunFiles('run_earlier', [{ path: QUOTE, expected: 'ai three', next: 'ai four' }]);
    writeFileSync(at(dir, QUOTE), 'ai three');
    expect(await s.abortRun()).toEqual({ restored: true });
    expect(text(dir, QUOTE)).toBe('ai two');
  });

  it('are rolled back with the documents, leaving one the author changed meanwhile as they left it', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'v1');
    await s.beginRun('run_both');
    await s.writeRunFiles('run_both', [{ path: QUOTE, expected: 'v1', next: 'ai quote' }]);
    await s.writeRunFiles('run_both', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await rename(s, 'run_both', 'Renamed by AI');
    // The author saves the lead endpoint in the Endpoints panel while the run goes on.
    writeFileSync(at(dir, LEAD), 'author lead');
    const r = await s.abortRun();
    expect(r).toEqual({ restored: false, kept: [LEAD] });
    expect(s.state.site.name).toBe('Lead site');
    expect(text(dir, QUOTE)).toBe('v1');
    expect(text(dir, LEAD)).toBe('author lead');
  });

  it('keep the declarations that read names the author added since', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_env');
    await s.writeRunFiles('run_env', [
      { path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' },
      { path: ENV_DECLARATIONS_FILE, expected: null, next: ENV_DECLARATIONS }
    ]);
    // The author declares a second name in the panel, which writes the names alone.
    writeFileSync(at(dir, ENV_NAMES_FILE), '["CRM_URL","CRM_KEY"]\n');
    expect(await s.abortRun()).toEqual({ restored: false, kept: [ENV_NAMES_FILE] });
    expect(text(dir, ENV_NAMES_FILE)).toBe('["CRM_URL","CRM_KEY"]\n');
    expect(text(dir, ENV_DECLARATIONS_FILE)).toBe(ENV_DECLARATIONS);
  });

  it('refuse a later write to a file the author changed after the run wrote it, whatever the run read since', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_again');
    await s.writeRunFiles('run_again', [{ path: LEAD, expected: null, next: 'ai one' }]);
    writeFileSync(at(dir, LEAD), 'author');
    const r = await s.writeRunFiles('run_again', [{ path: LEAD, expected: 'author', next: 'ai two' }]);
    expect(r).toMatchObject({ ok: false, conflict: LEAD });
    expect(text(dir, LEAD)).toBe('author');
    // Its rollback leaves the author's file.
    expect(await s.abortRun()).toEqual({ restored: false, kept: [LEAD] });
    expect(text(dir, LEAD)).toBe('author');
  });

  it('keep only the files of a batch that were written, when another editor saves one as it lands', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_batch');
    fault.beforePut = (path) => {
      if (path === ENV_DECLARATIONS_FILE) put(dir, ENV_DECLARATIONS_FILE, '// the developer’s own\n');
    };
    const r = await s.writeRunFiles('run_batch', [
      { path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' },
      { path: ENV_DECLARATIONS_FILE, expected: null, next: ENV_DECLARATIONS }
    ]);
    fault.beforePut = null;
    expect(r).toMatchObject({ ok: false, conflict: ENV_DECLARATIONS_FILE });
    expect(text(dir, ENV_NAMES_FILE)).toBe('["CRM_URL"]\n');
    expect(text(dir, ENV_DECLARATIONS_FILE)).toBe('// the developer’s own\n');
    // The marker names only what was written, so a rollback never takes the developer's file for the run's.
    expect(markerFiles(dir)).toEqual([ENV_NAMES_FILE]);
    expect(await s.abortRun()).toEqual({ restored: true });
    expect(has(dir, ENV_NAMES_FILE)).toBe(false);
    expect(text(dir, ENV_DECLARATIONS_FILE)).toBe('// the developer’s own\n');
  });

  it('are only files an AI request may change, for the run that holds the project, while it may', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_paths');
    for (const path of [
      'src/routes/+server.ts',
      'src/routes/about/+page.svelte',
      'src/routes/(shop)/api/cart/+server.ts',
      'src/routes/api/.hidden/+server.ts',
      '.env',
      'siteorigin/site.json',
      'src/routes/api/../+server.ts'
    ])
      expect((await s.writeRunFiles('run_paths', [{ path, expected: null, next: 'x' }])).ok, path).toBe(false);
    expect(await s.writeRunFiles('run_other', [{ path: LEAD, expected: null, next: 'x' }])).toMatchObject({ ok: false });
    // Named twice in one batch, nothing is written.
    expect(
      await s.writeRunFiles('run_paths', [
        { path: LEAD, expected: null, next: 'x' },
        { path: LEAD, expected: null, next: 'y' }
      ])
    ).toMatchObject({ ok: false });
    // Developer mode turned off as the write was about to land.
    expect(await s.writeRunFiles('run_paths', [{ path: LEAD, expected: null, next: 'x' }], () => false)).toMatchObject({ ok: false });
    // Too large for its own Undo to read back.
    expect(await s.writeRunFiles('run_paths', [{ path: LEAD, expected: null, next: '多'.repeat(200_000) }])).toMatchObject({ ok: false });
    // A file that is there already is not one the run reads as missing.
    put(dir, QUOTE, 'there');
    expect(await s.writeRunFiles('run_paths', [{ path: QUOTE, expected: null, next: 'x' }])).toMatchObject({ ok: false, conflict: QUOTE });
    expect(text(dir, QUOTE)).toBe('there');
    expect(has(dir, LEAD)).toBe(false);
    expect(s.runChanged()).toBe(false);
  });

  it('keep Undo from moving anything when an endpoint changed since, or when another endpoint now answers at its route', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_u');
    await rename(s, 'run_u', 'AI name');
    await s.writeRunFiles('run_u', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    const cursor = historyOf(s).cursor;
    writeFileSync(at(dir, LEAD), 'author lead');
    const refused = await s.undo();
    expect(refused).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(refused.error?.message).toContain(LEAD);
    expect(historyOf(s).cursor).toBe(cursor);
    expect(s.state.site.name).toBe('AI name');
    expect(text(dir, LEAD)).toBe('author lead');
    // Gone, as if taken back by hand: not the run's version either, so nothing moves.
    rmSync(at(dir, LEAD));
    expect((await s.undo()).ok).toBe(false);
    expect(s.state.site.name).toBe('AI name');
    // As the run left it, it goes back.
    put(dir, LEAD, 'ai lead');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.site.name).toBe('Lead site');
    expect(has(dir, LEAD)).toBe(false);
    // The author makes the same route in the other language: Redo would give it two endpoints.
    put(dir, 'src/routes/api/lead/+server.js', 'export const GET = () => {};');
    const twice = await s.redo();
    expect(twice).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(twice.error?.message).toContain('src/routes/api/lead/+server.js');
    expect(has(dir, LEAD)).toBe(false);
    expect(s.state.site.name).toBe('Lead site');
  });

  it('finish an Undo a crash stopped after its documents landed, endpoint and all, when the project opens again', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_c');
    await rename(s, 'run_c', 'AI name');
    await s.writeRunFiles('run_c', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    fault.beforePut = () => {
      throw new Error('power cut');
    };
    await expect(s.undo()).rejects.toThrow('power cut');
    fault.beforePut = null;
    expect(text(dir, LEAD)).toBe('ai lead');
    await s.releaseLock();
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('Lead site');
    expect(has(dir, LEAD)).toBe(false);
    expect(historyOf(again).cursor).toBe(historyOf(again).entries.length - 1);
    expect((await again.redo()).ok).toBe(true);
    expect(text(dir, LEAD)).toBe('ai lead');
  });

  it('say which endpoint an Undo left, when another editor saves it in the moment before it moves', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_k');
    await rename(s, 'run_k', 'AI name');
    await s.writeRunFiles('run_k', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    fault.beforePut = (path) => {
      if (path === LEAD) writeFileSync(at(dir, LEAD), 'author lead');
    };
    const r = await s.undo();
    fault.beforePut = null;
    expect(r).toMatchObject({ ok: true, kept: [LEAD] });
    expect(s.state.site.name).toBe('Lead site');
    expect(text(dir, LEAD)).toBe('author lead');
  });

  it('keep a multi-step Undo from moving when a file the steps end where they began was changed meanwhile', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'v1');
    await s.beginRun('run_one');
    await rename(s, 'run_one', 'One');
    await s.writeRunFiles('run_one', [{ path: QUOTE, expected: 'v1', next: 'v2' }]);
    await s.completeRun('AI: one');
    const first = historyOf(s).entries.at(-1)!.id;
    await s.beginRun('run_two');
    await rename(s, 'run_two', 'Two');
    await s.writeRunFiles('run_two', [{ path: QUOTE, expected: 'v2', next: 'v1' }]);
    await s.completeRun('AI: two');
    writeFileSync(at(dir, QUOTE), 'author');
    expect(await s.stepTo(first, 'undo')).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(s.state.site.name).toBe('Two');
    expect(text(dir, QUOTE)).toBe('author');
  });

  it('bring back no endpoint a crash left mid-Redo beside one made for its route while the app was closed', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_r');
    await rename(s, 'run_r', 'AI name');
    await s.writeRunFiles('run_r', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    expect((await s.undo()).ok).toBe(true);
    fault.beforePut = () => {
      throw new Error('power cut');
    };
    await expect(s.redo()).rejects.toThrow('power cut');
    fault.beforePut = null;
    await s.releaseLock();
    put(dir, 'src/routes/api/lead/+server.js', 'export const GET = () => {};');
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('AI name');
    expect(has(dir, LEAD)).toBe(false);
    expect(again.recoveryNotes.join(' ')).toContain(LEAD);
  });

  it('keep the declarations an Undo would remove when the names they read changed in the moment before', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_pair');
    await rename(s, 'run_pair', 'AI name');
    await s.writeRunFiles('run_pair', [
      { path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' },
      { path: ENV_DECLARATIONS_FILE, expected: null, next: ENV_DECLARATIONS }
    ]);
    await s.completeRun('AI: declare');
    fault.beforePut = (path) => {
      if (path === ENV_NAMES_FILE) writeFileSync(at(dir, ENV_NAMES_FILE), '["CRM_URL","MINE"]\n');
    };
    const r = await s.undo();
    fault.beforePut = null;
    expect(r).toMatchObject({ ok: true, kept: [ENV_NAMES_FILE, ENV_DECLARATIONS_FILE] });
    expect(text(dir, ENV_NAMES_FILE)).toBe('["CRM_URL","MINE"]\n');
    expect(text(dir, ENV_DECLARATIONS_FILE)).toBe(ENV_DECLARATIONS);
  });

  it('are never undone or redone by a request’s own History step: that is the author’s to take', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_h');
    await s.writeRunFiles('run_h', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    expect((await s.undo()).ok).toBe(true);
    await s.beginRun('run_step');
    expect(await s.stepHistoryForRun('run_step', 'redo')).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(has(dir, LEAD)).toBe(false);
    expect(s.activeRun?.id).toBe('run_step');
    await s.abortRun();
  });

  it('are taken back when a crash stops the run, leaving one the author changed since', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'v1');
    await s.beginRun('run_crash');
    await s.writeRunFiles('run_crash', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.writeRunFiles('run_crash', [{ path: QUOTE, expected: 'v1', next: 'ai quote' }]);
    await s.writeRunFiles('run_crash', [{ path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' }]);
    writeFileSync(at(dir, ENV_NAMES_FILE), '["MINE"]\n');
    await s.releaseLock();
    const again = await reopen(dir);
    expect(has(dir, LEAD)).toBe(false);
    expect(text(dir, QUOTE)).toBe('v1');
    expect(text(dir, ENV_NAMES_FILE)).toBe('["MINE"]\n');
    expect(again.recoveryNotes.join(' ')).toContain(ENV_NAMES_FILE);
    expect(has(dir, '.siteorigin/sessions/active-run.json')).toBe(false);
  });

  it('never bring back an endpoint the run deleted beside one made for its route since, when stopped or after a crash (#3062)', async () => {
    const QUOTE_TS = 'src/routes/api/quote/+server.ts';
    for (const how of ['stopped', 'crash'] as const) {
      const { dir, s } = await make();
      put(dir, QUOTE, 'v1');
      await s.beginRun(`run_${how}`);
      expect(await s.writeRunFiles(`run_${how}`, [{ path: QUOTE, expected: 'v1', next: null }])).toEqual({ ok: true });
      expect(has(dir, QUOTE)).toBe(false);
      // The author's editor makes the route again, in the other language, while the run is still going.
      put(dir, QUOTE_TS, 'export const GET = () => new Response("mine");');
      if (how === 'stopped') expect(await s.abortRun()).toEqual({ restored: false, kept: [QUOTE] });
      else {
        await s.releaseLock();
        const again = await reopen(dir);
        expect(again.recoveryNotes.join(' ')).toContain(QUOTE);
      }
      expect(has(dir, QUOTE)).toBe(false);
      expect(text(dir, QUOTE_TS)).toBe('export const GET = () => new Response("mine");');
    }
    // The run's own remake of the route, in the other language, goes as the deleted one comes back.
    for (const how of ['stopped', 'crash'] as const) {
      const { dir, s } = await make();
      put(dir, QUOTE, 'v1');
      await s.beginRun(`run_own_${how}`);
      expect(await s.writeRunFiles(`run_own_${how}`, [{ path: QUOTE, expected: 'v1', next: null }])).toEqual({ ok: true });
      expect(await s.writeRunFiles(`run_own_${how}`, [{ path: QUOTE_TS, expected: null, next: 'export const GET = () => {};' }])).toEqual({
        ok: true
      });
      if (how === 'stopped') expect(await s.abortRun()).toEqual({ restored: true });
      else {
        await s.releaseLock();
        await reopen(dir);
      }
      expect(text(dir, QUOTE)).toBe('v1');
      expect(has(dir, QUOTE_TS)).toBe(false);
    }
  });

  it('keep a run that changed only endpoint files when a crash stops it after its step was decided', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_decided');
    await s.writeRunFiles('run_decided', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    // The journal that decides the run is on disk; the crash comes before History takes its place.
    vi.spyOn(s as unknown as { installHistory: () => Promise<void> }, 'installHistory').mockRejectedValueOnce(new Error('power cut'));
    expect(await s.completeRun('AI: lead only')).toBe(true);
    await s.releaseLock();
    const again = await reopen(dir);
    expect(text(dir, LEAD)).toBe('ai lead');
    expect(historyOf(again).entries.at(-1)).toMatchObject({ runId: 'run_decided', files: { [LEAD]: { before: null } } });
    expect(again.recoveryNotes.join(' ')).not.toMatch(/could not be finished/);
    expect((await again.undoGroup('run_decided')).ok).toBe(true);
    expect(has(dir, LEAD)).toBe(false);
  });

  it('are never taken back on their own from the turn review, which would leave the endpoint behind', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_review');
    await rename(s, 'run_review', 'AI name');
    await s.writeRunFiles('run_review', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    await s.completeRun('AI: lead');
    const id = historyOf(s).entries.at(-1)!.id;
    // Reviewed in full (#2274), with the reason it can only be undone whole.
    expect(await s.reviewAiEntry(id)).toMatchObject({
      ok: true,
      review: { revert: { ok: false, reason: expect.stringContaining('API endpoints') } }
    });
    expect(await s.revertAiEntry(id)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringContaining('API endpoints') }
    });
    expect(s.state.site.name).toBe('AI name');
    expect(has(dir, LEAD)).toBe(true);
  });

  it('are named in the review of a turn that changed only them, which is never taken back on its own (#2274)', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_files_only');
    await s.writeRunFiles('run_files_only', [{ path: LEAD, expected: null, next: 'ai lead' }]);
    expect(await s.completeRun('AI: lead only')).toBe(true);
    const id = historyOf(s).entries.at(-1)!.id;
    const { review } = await s.reviewAiEntry(id);
    expect(review).toMatchObject({
      label: 'AI: lead only',
      changes: [{ owner: 'API endpoint /api/lead', property: 'Code', change: 'added' }],
      revert: { ok: false, reason: expect.stringContaining('API endpoints') }
    });
    expect(await s.revertAiEntry(id, { revision: review!.revision, history: review!.history })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' }
    });
    expect(text(dir, LEAD)).toBe('ai lead');
    // Undone whole, it says so, and still names what it changed.
    expect((await s.undoGroup('run_files_only')).ok).toBe(true);
    expect(has(dir, LEAD)).toBe(false);
    expect((await s.reviewAiEntry(id)).review).toMatchObject({
      applied: false,
      changes: [{ owner: 'API endpoint /api/lead', change: 'added' }],
      revert: { ok: false, reason: 'It is already undone.' }
    });
  });
});
