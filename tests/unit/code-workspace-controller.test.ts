/**
 * The code workspace through the Controller (#1483): it reaches the project's own code only in Developer mode and only
 * in the opening that asked, saves it as an outside editor would (no History step, no new revision), hands files to
 * the developer's editor only from inside the project, and runs the Svelte check and the project's tests.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCheckRun } from '@shared/code-workspace';
import type { CodeIntelQuery, CodeIntelReply } from '@shared/code-intel';
import { IPC } from '@shared/ipc-contract';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', trusted: true, toolsReady: true, trashed: [] as string[] }));
// The project's setup trusted and its website tools set up, unless a test says otherwise: what a test run waits on.
vi.mock('../../src/main/settings', async (original) => ({
  ...(await original<typeof import('../../src/main/settings')>()),
  isTrusted: async () => env.trusted
}));
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => env.toolsReady
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: {
    showItemInFolder: () => undefined,
    openPath: async () => '',
    trashItem: async (p: string) => (env.trashed.push(p), (await import('node:fs')).rmSync(p))
  },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { updateSettings } = await import('../../src/main/settings');
const { setEditorHandOff } = await import('../../src/main/external-editor');
const { sha } = await import('../../src/main/project/fsutil');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { defFile } = await import('@shared/component-paths');
const { NO_TEST_FILES } = await import('../../src/main/runtime/project-tests');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-code-ws-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.trusted = true;
  env.toolsReady = true;
  env.trashed = [];
});
afterEach(async () => {
  setEditorHandOff(null);
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void> };

/** A project with a code component and files of its own, open in a controller (no preview), Developer mode on. */
async function opened(files: Record<string, string> = {}) {
  const dir = join(temp('project'), 'site');
  const { state } = applyOperations(createStarterState('blank', 'Code', false), [
    { type: 'component.createCode', name: 'Greeting', source: '<p>Hello</p>\n' }
  ]);
  await (await ProjectSession.create(dir, state)).close();
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  const sent: Array<[string, unknown]> = [];
  c.send = ((channel: string, payload: unknown) => void sent.push([channel, payload])) as typeof c.send;
  controllers.push(c);
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  await updateSettings({ developerMode: true });
  const def = Object.values(session.state.components).find((d) => d.name === 'Greeting')!;
  return { c, dir, session, opening: c.openingKey!, def, sent };
}

/** The check's run once it has ended, as the last update sent for it says. */
async function ended(sent: Array<[string, unknown]>, runId: string): Promise<ProjectCheckRun> {
  for (let i = 0; i < 400; i++) {
    const last = sent.filter(([ch, p]) => ch === 'project-check:update' && (p as ProjectCheckRun).runId === runId).at(-1)?.[1] as
      ProjectCheckRun | undefined;
    if (last && last.status !== 'running') return last;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the check never ended');
}

describe('the code workspace in the controller', () => {
  it('asks code intelligence only about the project’s own scripts, in Developer mode and the opening that asked, and ends it with the checks (#4627)', async () => {
    const { c, dir, opening } = await opened({ 'src/lib/util.ts': 'export const a = 1;\n', 'src/lib/Card.svelte': '<p>card</p>\n' });
    const asked: Array<{ opening: string; project: unknown; query: unknown }> = [];
    let stops = 0;
    c.codeIntelClient = {
      ask: async (at, project, query) => (
        asked.push({ opening: at, project, query }),
        { ok: true, answer: { kind: 'hover', hover: null } }
      ),
      stop: () => void stops++
    };
    const q: CodeIntelQuery = { kind: 'hover', file: 'src/lib/util.ts', text: 'export const a = 1;\n', offset: 13 };
    expect(await c.codeIntel(opening, q)).toEqual({ ok: true, answer: { kind: 'hover', hover: null } });
    expect(asked).toEqual([{ opening, project: { dir, tools: expect.any(Number) }, query: q }]);
    // Diagnostics carry no place; the editor's text is optional.
    await c.codeIntel(opening, { kind: 'diagnostics', file: 'src/lib/util.ts' });
    expect(asked[1].query).toEqual({ kind: 'diagnostics', file: 'src/lib/util.ts' });
    // Refused before anything is asked: another opening, a file that is not there, a Svelte file (the project's own, or
    // a page the app writes), one the app writes, one outside src/, a place outside the text, a kind there is none of.
    for (const [at, query] of [
      ['another-opening', q],
      [opening, { ...q, file: 'src/lib/missing.ts' }],
      [opening, { ...q, file: 'src/lib/Card.svelte' }],
      [opening, { ...q, file: 'src/app.css' }],
      [opening, { ...q, file: 'src/routes/+page.svelte' }],
      [opening, { ...q, file: 'src/hooks.server.js' }],
      [opening, { ...q, file: '../outside.ts' }],
      [opening, { ...q, offset: 999 }],
      [opening, { ...q, kind: 'rename' }]
    ] as const)
      expect(await c.codeIntel(at, query)).toMatchObject({ ok: false, reason: 'refused' });
    expect(asked).toHaveLength(2);
    // A completion's details (#4628): the entry as the completions named it goes through, and only for that question.
    const details: CodeIntelQuery = { ...q, kind: 'completionDetails', entry: { name: 'read', source: 'ThisProperty/' } };
    await c.codeIntel(opening, { ...details, extra: 'dropped', entry: { ...details.entry, extra: 'dropped' } } as CodeIntelQuery);
    expect(asked[2].query).toEqual(details);
    await c.codeIntel(opening, { ...q, entry: { name: 'read' } });
    expect(asked[3].query).toEqual(q);
    // An entry TypeScript named no source for goes through without one.
    await c.codeIntel(opening, { ...details, entry: { name: 'value' } });
    expect(asked[4].query).toEqual({ ...q, kind: 'completionDetails', entry: { name: 'value' } });
    const bad = [undefined, null, 'read', { name: '' }, { name: 3 }, { name: 'x'.repeat(1025) }, { name: 'read', source: 4 }];
    for (const entry of [...bad, { name: 'read', source: 'x'.repeat(1025) }])
      expect(await c.codeIntel(opening, { ...details, entry } as unknown as CodeIntelQuery)).toMatchObject({
        ok: false,
        reason: 'refused'
      });
    expect(asked).toHaveLength(5);
    // Stopped while the question is being looked at: refused, and the worker is ended.
    const racing = c.codeIntel(opening, q);
    await c.stopProjectChecks();
    expect(await racing).toMatchObject({ ok: false, reason: 'refused' });
    expect(asked).toHaveLength(5);
    expect(stops).toBe(1);
    // Developer mode off: refused.
    await updateSettings({ developerMode: false });
    expect(await c.codeIntel(opening, q)).toMatchObject({
      ok: false,
      reason: 'refused',
      message: expect.stringContaining('Developer mode')
    });
    await updateSettings({ developerMode: true });
    // Closing the project ends it too.
    await c.close();
    expect(stops).toBeGreaterThan(1);
  });

  it('asks code intelligence nothing while the website tools are set up, and gives no answer begun before they were (#4627)', async () => {
    const { c, dir, opening } = await opened({ 'src/lib/util.ts': 'export const a = 1;\n' });
    const lifecycle = (c as unknown as { lifecycle: { toolsWork: { running: number; begun: number }; changingTools(): () => void } })
      .lifecycle;
    const ok: CodeIntelReply = { ok: true, answer: { kind: 'diagnostics', diagnostics: [] } };
    let during: (() => void) | null = null;
    let stops = 0;
    const asked: Array<{ project: unknown; text?: string; order?: number }> = [];
    c.codeIntelClient = {
      ask: async (_at, project, query, order) => {
        asked.push({ project, text: query.text, order });
        during?.();
        return ok;
      },
      stop: () => void stops++
    };
    const q: CodeIntelQuery = { kind: 'diagnostics', file: 'src/lib/util.ts' };
    // Being set up: what code intelligence was answering is stopped, and nothing is asked.
    const done = lifecycle.changingTools();
    expect(stops).toBe(1);
    expect(await c.codeIntel(opening, q)).toMatchObject({ ok: false, reason: 'unavailable', message: expect.stringMatching(/set up/) });
    expect(asked).toHaveLength(0);
    // Done: asked, with the setup it follows, so the worker builds again after each.
    done();
    expect(await c.codeIntel(opening, q)).toEqual(ok);
    expect(asked.at(-1)!.project).toEqual({ dir, tools: lifecycle.toolsWork.begun });
    // Begun (and done) again while the question was being answered: what was read meanwhile is not given.
    during = () => lifecycle.changingTools()();
    expect(await c.codeIntel(opening, q)).toMatchObject({ ok: false, reason: 'unavailable', message: expect.stringMatching(/set up/) });
    during = null;
    // The order is when the editor asked, counted before anything is checked.
    const replies = await Promise.all([c.codeIntel(opening, { ...q, text: 'first' }), c.codeIntel(opening, { ...q, text: 'second' })]);
    expect(replies).toEqual([ok, ok]);
    const order = (text: string) => asked.find((a) => a.text === text)!.order!;
    expect(order('second')).toBe(order('first') + 1);
    // Stopped while the worker answers: the answer is not given, to a person's question as to the background check.
    during = () => void c.stopProjectChecks();
    expect(await c.codeIntel(opening, q)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await c.codeIntel(opening, { kind: 'hover', file: 'src/lib/util.ts', offset: 0 })).toMatchObject({
      ok: false,
      reason: 'refused'
    });
  });

  it('lists, reads and saves the project’s own code in Developer mode, in the opening that asked, outside History', async () => {
    const { c, dir, session, opening } = await opened({ 'src/lib/util.js': 'export const a = 1;\n' });
    const listed = await c.codeFiles(opening);
    expect(listed).toMatchObject({ ok: true, readOnly: null });
    const paths = listed.ok ? listed.files.map((f) => f.path) : [];
    expect(paths).toContain('src/lib/util.js');
    // Generated pages, the app's folder and the code component's file are the app's.
    expect(paths.some((p) => p.startsWith('src/lib/siteorigin/') || p === 'src/routes/+page.svelte')).toBe(false);
    expect(await c.codeFiles('another-opening')).toMatchObject({ ok: false });
    const read = await c.readCodeFile(opening, 'src/lib/util.js');
    expect(read).toMatchObject({ ok: true, text: 'export const a = 1;\n', hash: sha(Buffer.from('export const a = 1;\n')) });
    const revision = session.revision;
    const saved = await c.saveCodeFile(opening, 'src/lib/util.js', 'export const a = 2;\n', read.ok ? read.hash : '');
    expect(saved).toMatchObject({ ok: true });
    expect(readFileSync(join(dir, 'src/lib/util.js'), 'utf8')).toBe('export const a = 2;\n');
    expect(session.revision).toBe(revision);
    expect(await c.saveCodeFile(opening, 'src/routes/+page.svelte', '<p>mine</p>', 'x')).toMatchObject({ ok: false, reason: 'claimed' });
    // Developer mode off: nothing of the project's code is reached.
    await updateSettings({ developerMode: false });
    expect(await c.codeFiles(opening)).toMatchObject({ ok: false, message: expect.stringContaining('Developer mode') });
    expect(await c.saveCodeFile(opening, 'src/lib/util.js', 'x', sha(Buffer.from('export const a = 2;\n')))).toMatchObject({ ok: false });
    expect(readFileSync(join(dir, 'src/lib/util.js'), 'utf8')).toBe('export const a = 2;\n');
  });

  it('creates, renames and deletes the project’s own code, outside History, the generated server hook giving way to its own (#1873)', async () => {
    const { c, dir, session, opening, sent } = await opened();
    const revision = session.revision;
    const generatedHook = join(dir, 'src/hooks.server.js');
    expect(existsSync(generatedHook)).toBe(true);
    // A helper: made, listed and read; nothing generated changes.
    expect(await c.createCodeFile(opening, 'src/lib/format.ts')).toEqual({ ok: true, path: 'src/lib/format.ts' });
    const listed = await c.codeFiles(opening);
    expect(listed.ok && listed.files.map((f) => f.path)).toContain('src/lib/format.ts');
    expect(await c.createCodeFile(opening, 'src/lib/format.ts')).toMatchObject({ ok: false, reason: 'exists' });
    expect(await c.createCodeFile(opening, 'src/hooks.server.js')).toMatchObject({ ok: false, reason: 'claimed' });
    expect(await c.createCodeFile(opening, 'src/lib/siteorigin/x.ts')).toMatchObject({ ok: false, reason: 'refused' });
    expect(await c.createCodeFile('another-opening', 'src/lib/other.ts')).toMatchObject({ ok: false, reason: 'closed' });
    // The project's own server hook takes the generated one's place before the call returns.
    sent.length = 0;
    expect(await c.createCodeFile(opening, 'src/hooks.server.ts')).toEqual({ ok: true, path: 'src/hooks.server.ts' });
    expect(readFileSync(join(dir, 'src/hooks.server.ts'), 'utf8')).toContain('sequence(siteoriginHandle, yourHandle)');
    expect(existsSync(generatedHook)).toBe(false);
    expect(session.appWrites()('src/hooks.server.ts')).toBe(false);
    // Asked again, it is refused, and nothing follows: no publication, no word to the editor.
    sent.length = 0;
    expect(await c.createCodeFile(opening, 'src/hooks.server.ts')).toMatchObject({ ok: false, reason: 'exists' });
    expect(sent.some(([ch]) => ch === 'project:changed')).toBe(false);
    // Renamed away, the generated hook comes back; renamed back, it goes again.
    const hook = sha(readFileSync(join(dir, 'src/hooks.server.ts')));
    expect(await c.renameCodeFile(opening, 'src/hooks.server.ts', 'src/lib/hook-draft.ts', hook)).toEqual({
      ok: true,
      path: 'src/lib/hook-draft.ts'
    });
    expect(existsSync(generatedHook)).toBe(true);
    expect(await c.renameCodeFile(opening, 'src/lib/hook-draft.ts', 'src/hooks.server.ts', hook)).toEqual({
      ok: true,
      path: 'src/hooks.server.ts'
    });
    expect(existsSync(generatedHook)).toBe(false);
    // Deleted (to the Trash), the generated hook is back.
    expect(await c.deleteCodeFile(opening, 'src/hooks.server.ts', 'not-what-was-read')).toMatchObject({ ok: false, reason: 'changed' });
    expect(await c.deleteCodeFile(opening, 'src/hooks.server.ts', hook)).toEqual({ ok: true });
    expect(env.trashed).toEqual([join(dir, 'src/hooks.server.ts')]);
    expect(existsSync(join(dir, 'src/hooks.server.ts'))).toBe(false);
    expect(existsSync(generatedHook)).toBe(true);
    // The editor is told, so the preview and Project health follow.
    expect(sent.some(([ch]) => ch === 'project:changed')).toBe(true);
    expect(session.revision).toBe(revision);
    // Developer mode off: nothing is made.
    await updateSettings({ developerMode: false });
    expect(await c.createCodeFile(opening, 'src/lib/late.ts')).toMatchObject({ ok: false, reason: 'read-only' });
    expect(existsSync(join(dir, 'src/lib/late.ts'))).toBe(false);
  });

  it('hands only files inside the project to the developer’s editor', async () => {
    // A TypeScript file, which the system's own app opens on Windows too (a .js file is shown in File Explorer there).
    const { c, dir, opening, def } = await opened({ 'src/lib/util.ts': 'x\n' });
    const handed: string[] = [];
    setEditorHandOff({ openPath: async (p) => (handed.push(p), ''), reveal: () => undefined, launch: async () => undefined });
    expect(await c.openInEditor(opening, { kind: 'file', path: 'src/lib/util.ts' })).toEqual({ ok: true });
    expect(await c.openInEditor(opening, { kind: 'component', definitionId: def.id })).toEqual({ ok: true });
    expect(await c.openInEditor(opening, { kind: 'project' })).toEqual({ ok: true });
    expect(handed).toEqual([join(dir, 'src/lib/util.ts'), join(dir, ...defFile(def).split('/')), dir]);
    // A script, by this computer's own rules: Windows would run it, so there it is shown in File Explorer.
    writeFileSync(join(dir, 'src/lib/run.js'), 'x\n');
    const scripts = { opened: [] as string[], revealed: [] as string[] };
    setEditorHandOff({
      openPath: async (p) => (scripts.opened.push(p), ''),
      reveal: (p) => void scripts.revealed.push(p),
      launch: async () => undefined
    });
    const script = await c.openInEditor(opening, { kind: 'file', path: 'src/lib/run.js' });
    const run = [join(dir, 'src/lib/run.js')];
    if (process.platform === 'win32') {
      // Shown, and the author asked to choose an editor that opens it.
      expect(script).toMatchObject({ ok: false, chooseAgain: true, message: expect.stringContaining('File Explorer') });
      expect(scripts).toEqual({ opened: [], revealed: run });
    } else {
      expect(script).toEqual({ ok: true });
      expect(scripts).toEqual({ opened: run, revealed: [] });
    }
    setEditorHandOff({ openPath: async (p) => (handed.push(p), ''), reveal: () => undefined, launch: async () => undefined });
    for (const target of [
      { kind: 'file', path: '../outside.js' },
      { kind: 'file', path: 'src/routes/+page.svelte' },
      { kind: 'component', definitionId: 'nope' },
      { kind: 'shell', command: 'rm' },
      null
    ])
      expect(await c.openInEditor(opening, target), JSON.stringify(target)).toMatchObject({ ok: false });
    expect(await c.openInEditor('another-opening', { kind: 'project' })).toMatchObject({ ok: false });
    expect(handed).toHaveLength(3);
  });

  it('compiles every Svelte file, the project’s own included, and says which did not compile', async () => {
    const { c, opening, sent } = await opened({ 'src/lib/Card.svelte': '<p>{#if}</p>\n', 'src/lib/Fine.svelte': '<p>fine</p>\n' });
    const started = await c.runProjectCheck(opening, 'svelte');
    expect(started).toMatchObject({ ok: true, run: { task: 'svelte', status: 'running' } });
    const run = await ended(sent, started.ok ? started.run.runId : '');
    expect(run.status).toBe('failed');
    expect(run.problems).toEqual([expect.objectContaining({ file: 'src/lib/Card.svelte', line: 1 })]);
    expect(run.files).toBeGreaterThan(2);
    expect((await c.projectChecks(opening))[0]).toMatchObject({ runId: run.runId, status: 'failed' });
    expect(await c.runProjectCheck(opening, 'lint')).toMatchObject({ ok: false });
  });

  it('compiles exactly the website’s Svelte files and the project’s own, in the workers', async () => {
    const { c, opening, sent } = await opened({ 'src/lib/Card.svelte': '<p>card</p>\n', 'src/lib/util.js': 'export {};\n' });
    let seen: string[] = [];
    c.compileSvelte = async (files) => {
      seen = files.map(([p]) => p);
      return {
        outcomes: files.map(([p]) => (p === 'src/routes/+page.svelte' ? { message: 'Unexpected token\nmore', start: { line: 2 } } : null)),
        runs: files.length
      };
    };
    const started = await c.runProjectCheck(opening, 'svelte');
    const run = await ended(sent, started.ok ? started.run.runId : '');
    expect(seen).toContain('src/routes/+page.svelte');
    expect(seen).toContain('src/lib/Card.svelte');
    expect(seen.every((p) => p.endsWith('.svelte'))).toBe(true);
    expect(run).toMatchObject({
      status: 'failed',
      files: seen.length,
      problems: [{ file: 'src/routes/+page.svelte', line: 2, message: 'Unexpected token' }]
    });
  });

  it('runs a declared test once, gives back the run already going, and stops it, waiting, when the project closes', async () => {
    const { c, opening, sent } = await opened({ 'package.json': JSON.stringify({ name: 'site', scripts: { test: 'vitest run' } }) });
    const seen = { started: 0, aborted: false, ended: false };
    c.projectTestRunner = async (opts) => {
      seen.started++;
      opts.onOutput(['RUN  v4']);
      await new Promise((r) => opts.signal.addEventListener('abort', r));
      seen.aborted = true;
      await new Promise((r) => setTimeout(r, 200));
      seen.ended = true;
      return { status: 'cancelled', exitCode: null, summary: 'Stopped.' };
    };
    const first = await c.runProjectCheck(opening, 'test');
    expect(first.ok).toBe(true);
    const runId = first.ok ? first.run.runId : '';
    for (let i = 0; i < 100 && !seen.started; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen.started).toBe(1);
    expect(await c.runProjectCheck(opening, 'test')).toMatchObject({ ok: true, run: { runId } });
    expect(seen.started).toBe(1);
    // A Stop from another opening stops nothing.
    await c.stopProjectCheck('another-opening', runId);
    expect(seen.aborted).toBe(false);
    expect(sent.some(([ch, p]) => ch === 'project-check:update' && (p as ProjectCheckRun).lines.includes('RUN  v4'))).toBe(true);
    const updates = sent.length;
    await c.close();
    // The close stopped it and waited for it to end before letting the project go; nothing more was told.
    expect(seen).toEqual({ started: 1, aborted: true, ended: true });
    expect(sent.slice(updates).some(([ch]) => ch === 'project-check:update')).toBe(false);
  });

  it('says a run stopped from outside (a takeover, Developer mode off) is stopped, and tells nothing more of it', async () => {
    const { c, opening, sent } = await opened({ 'package.json': JSON.stringify({ name: 'site', scripts: { test: 'vitest run' } }) });
    let release: (() => void) | null = null;
    let listening = false;
    c.projectTestRunner = async (opts) => {
      await new Promise<void>((r) => {
        opts.signal.addEventListener('abort', () => (release = r));
        listening = true;
      });
      opts.onOutput(['after the stop']);
      return { status: 'cancelled', exitCode: null, summary: 'Stopped.' };
    };
    const started = await c.runProjectCheck(opening, 'test');
    const runId = started.ok ? started.run.runId : '';
    for (let i = 0; i < 200 && !listening; i++) await new Promise((r) => setTimeout(r, 10));
    expect(listening).toBe(true);
    const stopping = c.stopProjectChecks();
    const last = sent
      .filter(([ch, p]) => ch === 'project-check:update' && (p as ProjectCheckRun).runId === runId)
      .at(-1)?.[1] as ProjectCheckRun;
    expect(last).toMatchObject({ status: 'cancelled', summary: 'Stopped.' });
    const told = sent.length;
    (release as unknown as () => void)();
    await stopping;
    expect(sent.slice(told).some(([ch]) => ch === 'project-check:update')).toBe(false);
  });

  it('starts no test of a project whose setup changed since it was trusted, or whose tools are not set up', async () => {
    const { c, opening, sent } = await opened({ 'package.json': JSON.stringify({ name: 'site', scripts: { test: 'vitest run' } }) });
    let runs = 0;
    c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: 'The tests passed.' });
    env.trusted = false;
    const untrusted = await c.runProjectCheck(opening, 'test');
    expect(await ended(sent, untrusted.ok ? untrusted.run.runId : '')).toMatchObject({
      status: 'not-started',
      summary: expect.stringContaining('trust')
    });
    env.trusted = true;
    env.toolsReady = false;
    const unready = await c.runProjectCheck(opening, 'test');
    expect(await ended(sent, unready.ok ? unready.run.runId : '')).toMatchObject({
      status: 'not-started',
      summary: expect.stringContaining('website tools')
    });
    expect(runs).toBe(0);
    env.toolsReady = true;
    const ready = await c.runProjectCheck(opening, 'test');
    expect(await ended(sent, ready.ok ? ready.run.runId : '')).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(runs).toBe(1);
  });

  it('hands nothing over and runs nothing with Developer mode off', async () => {
    const { c, opening } = await opened({ 'package.json': JSON.stringify({ name: 'site', scripts: { test: 'vitest run' } }) });
    const handed: string[] = [];
    setEditorHandOff({
      openPath: async (p) => (handed.push(p), ''),
      reveal: (p) => void handed.push(p),
      launch: async (_e, t) => void handed.push(t)
    });
    let runs = 0;
    c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: '' });
    await updateSettings({ developerMode: false });
    expect(await c.openInEditor(opening, { kind: 'project' })).toMatchObject({ ok: false });
    expect(await c.runProjectCheck(opening, 'svelte')).toMatchObject({ ok: false });
    expect(await c.runProjectCheck(opening, 'test')).toMatchObject({ ok: false });
    expect(await c.readCodeFile(opening, 'package.json')).toMatchObject({ ok: false });
    expect(handed).toEqual([]);
    expect(runs).toBe(0);
  });

  it('makes a project from the starter without Vitest, and runs nothing until it has a test (#2232, #3821)', async () => {
    const starter = join(process.cwd(), 'templates', 'sveltekit-brochure', 'files');
    const pkg = readFileSync(join(starter, 'package.json'), 'utf8');
    const lock = readFileSync(join(starter, 'package-lock.json'), 'utf8');
    const { c, opening, sent } = await opened({ 'package.json': pkg, 'package-lock.json': lock });
    const manifest = JSON.parse(pkg) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    expect(manifest.scripts.test).toBeUndefined();
    expect(manifest.devDependencies.vitest).toBeUndefined();
    expect((JSON.parse(lock) as { packages: Record<string, unknown> }).packages['node_modules/vitest']).toBeUndefined();
    let runs = 0;
    c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: 'The tests passed.' });
    const started = await c.runProjectCheck(opening, 'test');
    expect(await ended(sent, started.ok ? started.run.runId : '')).toMatchObject({ status: 'not-started', summary: NO_TEST_FILES });
    expect(runs).toBe(0);
  });

  it('runs no tests the project does not declare, and has none of', async () => {
    const { c, opening, sent } = await opened({
      'package.json': JSON.stringify({ name: 'site', scripts: { dev: 'vite dev' } }),
      'node_modules/x/a.test.js': '',
      'build/b.test.js': '',
      '.svelte-kit/c.test.js': ''
    });
    const started = await c.runProjectCheck(opening, 'test');
    const run = await ended(sent, started.ok ? started.run.runId : '');
    expect(run).toMatchObject({ status: 'not-started', summary: NO_TEST_FILES });
  });
});

describe('the code workspace’s IPC for new, renamed and deleted files (#1873)', () => {
  // The browser tests stand in for the bridge, and the controller tests call the controller: a method wired to another
  // channel, or a channel the main process never handles, would pass them all.
  const main = readFileSync('src/main/index.ts', 'utf8');
  it.each([
    ['createCodeFile', 'controller.createCodeFile(opening, path)'],
    ['renameCodeFile', 'controller.renameCodeFile(opening, from, to, expectedHash)'],
    ['deleteCodeFile', 'controller.deleteCodeFile(opening, path, expectedHash)']
  ])('project.%s invokes its own channel, which the main process hands to the controller', (method, call) => {
    expect(IPC[`project:${method}` as keyof typeof IPC]?.api).toBe(`project.${method}`);
    const at = main.indexOf(`handle('project:${method}'`);
    expect(at).toBeGreaterThan(-1);
    expect(main.indexOf(`handle('project:${method}'`, at + 1)).toBe(-1);
    expect(main.slice(at).match(/^handle\([\s\S]*?\);/)?.[0]).toContain(call);
  });
});
