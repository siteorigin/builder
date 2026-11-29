/**
 * An AI run's endpoint files (#1974): the site's API endpoints and variable declarations a run writes besides its
 * documents are its History step's, with its documents. Undo takes them back and Redo puts them back; a rollback and a
 * crash recovery take them back; and a file the author changed meanwhile (in the Endpoints panel, say) is never
 * overwritten: it is left as it is and named.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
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
const historyOf = (s: ProjectSession) => (s as unknown as { history: { cursor: number; entries: Array<{ runId?: string; docs: Record<string, unknown>; files?: Record<string, { before: string | null; after: string | null }> }> } }).history;
const rename = (s: ProjectSession, runId: string, name: string) => s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'AI', source: 'ai', runId, history: false });

describe('an AI run’s endpoint files', () => {
  it('are one History step with its documents: Undo takes them all back, Redo puts them back', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_lead');
    expect((await rename(s, 'run_lead', 'Solar leads')).ok).toBe(true);
    expect(await s.writeRunFiles('run_lead', [{ path: LEAD, expected: null, next: 'export const POST = () => new Response("ok");\n' }])).toEqual({ ok: true });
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
  });

  it('make a History step of their own when the run changed no document, and an existing endpoint goes back as it was', async () => {
    const { dir, s } = await make();
    put(dir, QUOTE, 'export const GET = () => new Response("v1");\n');
    await s.beginRun('run_quote');
    expect(s.runChanged()).toBe(false);
    expect(await s.writeRunFiles('run_quote', [{ path: QUOTE, expected: 'export const GET = () => new Response("v1");\n', next: 'export const GET = () => new Response("v2");\n' }])).toEqual({ ok: true });
    expect(s.runChanged()).toBe(true);
    expect(await s.completeRun('AI: quote v2')).toBe(true);
    expect(historyOf(s).entries.at(-1)?.docs).toEqual({});
    expect((await s.undoGroup('run_quote')).ok).toBe(true);
    expect(text(dir, QUOTE)).toContain('v1');
    expect((await s.redo()).ok).toBe(true);
    expect(text(dir, QUOTE)).toContain('v2');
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

  it('are only files an AI request may change, for the run that holds the project', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_paths');
    for (const path of ['src/routes/+server.ts', 'src/routes/about/+page.svelte', 'src/routes/(shop)/api/cart/+server.ts', 'src/routes/api/.hidden/+server.ts', '.env', 'siteorigin/site.json', 'src/routes/api/../+server.ts'])
      expect((await s.writeRunFiles('run_paths', [{ path, expected: null, next: 'x' }])).ok, path).toBe(false);
    expect(await s.writeRunFiles('run_other', [{ path: LEAD, expected: null, next: 'x' }])).toMatchObject({ ok: false });
    // A file that is there already is not one the run reads as missing.
    put(dir, QUOTE, 'there');
    expect(await s.writeRunFiles('run_paths', [{ path: QUOTE, expected: null, next: 'x' }])).toMatchObject({ ok: false, conflict: QUOTE });
    expect(text(dir, QUOTE)).toBe('there');
    expect(has(dir, LEAD)).toBe(false);
  });

  it('keep Undo from moving anything when an endpoint changed since, and let Undo finish a step a crash left with its files moved', async () => {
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
    // Put back as the run left it, then taken away as an Undo stopped after its files would leave it.
    writeFileSync(at(dir, LEAD), 'ai lead');
    rmSync(at(dir, LEAD));
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.site.name).toBe('Lead site');
    expect(has(dir, LEAD)).toBe(false);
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
});
