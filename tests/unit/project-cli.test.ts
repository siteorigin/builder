/**
 * The headless project CLI (#4576): read commands, write commands that only plan unless `--apply` is given, writes
 * through the app's own pipeline and save gate under the project lock, digest checks, rollback, the undo journal and
 * the recovery of a change cut short. The golden cases pin the JSON envelope and the exit codes scripts rely on.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  promises as fsp,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { OPERATION_SCHEMAS } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { stateToDocs } from '../../src/main/project/documents';
import { runCli, type CliOptions } from '../../src/main/project-cli/cli';
import { appUserData, loadCliThemes } from '../../src/main/project-cli/themes';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { restorePacks, ROOT } from './fixtures/packs';
import { projectOnRelease, signRelease, TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { COMMANDS } from '../../src/main/project-cli/commands';
import { CliError, EXIT } from '../../src/main/project-cli/envelope';
import { parseOperations, planOperations, readSnapshot, removesSomething } from '../../src/main/project-cli/plan';
import {
  checkUnchanged,
  CLI_CHANGE_CUT_SHORT,
  commit,
  JOURNAL_DIR,
  MAX_ENTRIES,
  cliJournalMark,
  planUndo,
  pushEntry,
  readHistory,
  recover,
  sameUndo
} from '../../src/main/project-cli/transaction';
import type { ReadOnlyInfo } from '../../src/main/project/session-types';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));
const { ProjectSession } = await import('../../src/main/project/session');

vi.setConfig({ testTimeout: 60_000 });

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const HEX = expect.stringMatching(/^[0-9a-f]{64}$/);

function writeDocs(dir: string, docs: Map<string, string>) {
  for (const [p, t] of docs) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
}

/** A starter project on disk, as the app writes one. */
function project(): { dir: string; state: ProjectState } {
  const dir = mkdtempSync(join(tmpdir(), 'so-cli-'));
  dirs.push(dir);
  const state = createStarterState('business', 'Harbour', false);
  writeDocs(dir, stateToDocs(state));
  return { dir, state };
}

/** Every file under `dir` with its content's hash. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = sha(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

async function cli(argv: string[], stdin = '', opts: CliOptions = {}) {
  let out = '';
  let err = '';
  const code = await runCli(argv, { stdout: (t) => (out += t), stderr: (t) => (err += t), stdin: async () => stdin }, opts);
  let env: Record<string, unknown> | null = null;
  try {
    env = JSON.parse(out);
  } catch {
    env = null;
  }
  return { code, out, err, env };
}

const homeOf = (state: ProjectState) => Object.values(state.pages).find((p) => p.route === '/')!;

describe('project CLI: golden envelopes and exit codes', () => {
  it('plans a change without writing anything, and says exactly which file it would change', async () => {
    const { dir } = project();
    const before = tree(dir);
    const r = await cli(['site', 'update', '--name', 'Harbour Studio', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.OK);
    expect(r.env).toEqual({
      schemaVersion: 1,
      command: 'site.update',
      ok: true,
      dryRun: true,
      exitCode: 0,
      result: {
        action: 'apply',
        status: 'planned',
        requiresYes: false,
        operations: ['site.update'],
        results: [expect.any(Object)],
        // The project's own name follows the site's.
        files: [
          {
            path: 'siteorigin.project.json',
            change: 'update',
            beforeSha256: sha(readFileSync(join(dir, 'siteorigin.project.json'))),
            afterSha256: HEX
          },
          {
            path: 'siteorigin/site.json',
            change: 'update',
            beforeSha256: sha(readFileSync(join(dir, 'siteorigin/site.json'))),
            afterSha256: HEX
          }
        ]
      },
      diagnostics: [],
      error: null
    });
    expect(tree(dir)).toEqual(before);
    expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
  });

  it('applies the change it planned, and the envelope says it was written', async () => {
    const { dir } = project();
    const planned = await cli(['site', 'update', '--name', 'Harbour Studio', '--project', dir, '--json']);
    const r = await cli(['site', 'update', '--name', 'Harbour Studio', '--project', dir, '--json', '--apply']);
    expect(r.code).toBe(EXIT.OK);
    expect(r.env).toEqual({ ...planned.env, dryRun: false, result: { ...(planned.env!.result as object), status: 'applied' } });
    const file = readFileSync(join(dir, 'siteorigin/site.json'));
    const files = (planned.env!.result as { files: Array<{ path: string; afterSha256: string }> }).files;
    expect(sha(file)).toBe(files.find((f) => f.path === 'siteorigin/site.json')!.afterSha256);
    expect(JSON.parse(file.toString()).name).toBe('Harbour Studio');
    // The lock is let go.
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
  });

  it('reads the project: list pages', async () => {
    const { dir, state } = project();
    const r = await cli(['list', 'pages', '--project', dir, '--json']);
    expect(r.code).toBe(0);
    expect(r.env).toEqual({
      schemaVersion: 1,
      command: 'list.pages',
      ok: true,
      dryRun: false,
      exitCode: 0,
      result: {
        items: Object.values(state.pages)
          .map((p) => ({ id: p.id, title: p.title, route: p.route, draft: false }))
          .sort((a, b) => (a.route < b.route ? -1 : 1))
      },
      diagnostics: [],
      error: null
    });
  });

  it('refuses to remove without --yes, carrying the plan, and writes nothing', async () => {
    const { dir, state } = project();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const before = tree(dir);
    const r = await cli(['pages', 'delete', about.id, '--replacement', homeOf(state).id, '--project', dir, '--json', '--apply']);
    expect(r.code).toBe(EXIT.REFUSED);
    expect(r.env).toMatchObject({
      schemaVersion: 1,
      command: 'pages.delete',
      ok: false,
      dryRun: false,
      exitCode: 4,
      result: { action: 'apply', status: 'planned', requiresYes: true, operations: ['page.remove'] },
      error: { code: 'CONFIRMATION_REQUIRED', message: expect.stringContaining('--yes'), paths: [] }
    });
    expect((r.env!.result as { files: Array<{ path: string; change: string }> }).files).toContainEqual(
      expect.objectContaining({ path: `siteorigin/pages/${about.id}.json`, change: 'delete' })
    );
    expect(tree(dir)).toEqual(before);
    const yes = await cli(['pages', 'delete', about.id, '--replacement', homeOf(state).id, '--project', dir, '--apply', '--yes']);
    expect(yes.code).toBe(0);
    expect(existsSync(join(dir, `siteorigin/pages/${about.id}.json`))).toBe(false);
  });

  it('a raw batch needs --yes exactly as the command for the same change does', async () => {
    const { dir, state } = project();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const ops = JSON.stringify([{ type: 'page.remove', pageId: about.id, replacementPageId: homeOf(state).id }]);
    const raw = await cli(['apply', '--ops', ops, '--project', dir, '--json']);
    const named = await cli(['pages', 'delete', about.id, '--replacement', homeOf(state).id, '--project', dir, '--json']);
    expect((raw.env!.result as { requiresYes: boolean }).requiresYes).toBe(true);
    expect((raw.env!.result as { files: unknown }).files).toEqual((named.env!.result as { files: unknown }).files);
  });

  it('doctor on a damaged document: exit 3, naming the file', async () => {
    const { dir, state } = project();
    const page = `siteorigin/pages/${homeOf(state).id}.json`;
    writeFileSync(join(dir, page), '{"id": ');
    const r = await cli(['doctor', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env).toEqual({
      schemaVersion: 1,
      command: 'doctor',
      ok: false,
      dryRun: false,
      exitCode: 3,
      result: null,
      diagnostics: [],
      error: { code: 'INVALID_PROJECT', message: expect.stringContaining(page), paths: [page] }
    });
  });

  it('doctor on a project whose documents break its rules: exit 3, with the errors', async () => {
    const { dir, state } = project();
    const ok = await cli(['doctor', '--project', dir, '--json']);
    expect(ok.code).toBe(0);
    expect(ok.env).toMatchObject({ command: 'doctor', ok: true, exitCode: 0, error: null, result: { counts: { error: 0 } } });
    // Two pages at one address.
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    writeFileSync(join(dir, `siteorigin/pages/${about.id}.json`), JSON.stringify({ ...about, route: '/contact/' }, null, 2));
    const r = await cli(['doctor', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env).toMatchObject({ command: 'doctor', ok: false, exitCode: 3, error: null });
    expect((r.env!.result as { counts: { error: number } }).counts.error).toBeGreaterThan(0);
    expect((r.env!.diagnostics as Array<{ severity: string }>)[0].severity).toBe('error');
    const words = await cli(['doctor', '--project', dir]);
    expect(words.code).toBe(3);
    expect(words.out).toMatch(/^error: /m);
  });

  it('doctor names a project code component whose file is gone (CODE_SOURCE_MISSING): exit 3', async () => {
    const { dir, state } = project();
    const ops = [{ type: 'component.createCode', name: 'Widget', source: '<p>hi</p>', properties: {} }] as never;
    const next = applyOperations(state, ops, { author: 'user' }).state;
    writeDocs(dir, stateToDocs(next));
    const def = Object.values(next.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
    expect(def.sourcePath).toBeTruthy();
    const ok = await cli(['doctor', '--project', dir, '--json']);
    expect(ok.code).toBe(0);
    expect((ok.env!.diagnostics as Array<{ code: string }>).some((d) => d.code === 'CODE_SOURCE_MISSING')).toBe(false);
    rmSync(join(dir, def.sourcePath!));
    const r = await cli(['doctor', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env!.diagnostics).toContainEqual({
      severity: 'error',
      code: 'CODE_SOURCE_MISSING',
      owner: { kind: 'component', id: def.id },
      site: def.sourcePath,
      message: expect.stringContaining(`“Widget” has no file at ${def.sourcePath}`)
    });
  });

  it('a code component whose file is there but empty is not missing', async () => {
    const { dir, state } = project();
    const ops = [{ type: 'component.createCode', name: 'Widget', source: '<p>hi</p>', properties: {} }] as never;
    const next = applyOperations(state, ops, { author: 'user' }).state;
    writeDocs(dir, stateToDocs(next));
    const def = Object.values(next.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
    writeFileSync(join(dir, def.sourcePath!), '');
    const r = await cli(['doctor', '--project', dir, '--json']);
    expect((r.env!.diagnostics as Array<{ code: string }>).some((d) => d.code === 'CODE_SOURCE_MISSING')).toBe(false);
  });

  it.each([
    [
      'a theme the CLI has no release of',
      () => ({ id: 'studio', version: '1.2.3', digest: 'a'.repeat(64), site: 'studio' }),
      'This project uses the theme "studio" 1.2.3, so the siteorigin CLI cannot check or change it. It is not installed in SiteOrigin Builder. Install 1.2.3 or a newer release of "studio" in SiteOrigin Builder, or name a folder that holds it with --themes-dir <folder>, and run the command again.'
    ],
    [
      'a theme the CLI has no release of, with no copy recorded',
      () => ({ id: 'studio', version: '1.2.3', site: 'studio' }),
      // Installing it would not open it (#5459): the CLI never says to.
      'This project uses the theme "studio" 1.2.3, so the siteorigin CLI cannot check or change it. Its theme lock does not record a release of the theme by its version and digest, so no installed release opens it: open the project in the copy of SiteOrigin Builder it was made with.'
    ],
    [
      'an installed theme with the ID of one the app ships',
      () => ({ id: 'foundation-alt', version: '0.1.0', digest: 'b'.repeat(64), site: 'foundation-alt' }),
      'this copy of SiteOrigin Builder has its own release with that ID, which is a different design.'
    ],
    [
      // Another copy of the release the app's own signed one is (#5459): neither is another design.
      'another copy of a release the app ships signed',
      (s: ProjectState) => ({ id: s.site.themeId, version: s.themeLock.theme.version, digest: 'b'.repeat(64), site: s.site.themeId }),
      'This project uses the theme "foundation" 0.1.0, but the release with that version this copy of SiteOrigin Builder has is a different copy.'
    ]
  ])('names the theme the CLI cannot load (%s): exit 3, for doctor and for a plan', async (_what, lockOf, wording) => {
    const { dir, state } = project();
    const { site, ...theme } = lockOf(state);
    writeDocs(dir, stateToDocs({ ...state, site: { ...state.site, themeId: site }, themeLock: { ...state.themeLock, theme } }));
    const doctor = await cli(['doctor', '--project', dir, '--json']);
    expect(doctor.code).toBe(EXIT.INVALID_PROJECT);
    expect(doctor.env!.diagnostics).toEqual([{ severity: 'error', code: 'THEME_UNAVAILABLE', message: expect.stringContaining(wording) }]);
    const plan = await cli(['site', 'update', '--name', 'Elsewhere', '--project', dir, '--json']);
    expect(plan.code).toBe(EXIT.INVALID_PROJECT);
    expect(plan.env).toMatchObject({ ok: false, error: { code: 'THEME_UNAVAILABLE', message: expect.stringContaining(wording) } });
  });

  it.each([
    [['frobnicate'], EXIT.USAGE, 'USAGE'],
    [['pages', 'create', '--bogus', 'x'], EXIT.USAGE, 'USAGE'],
    [['apply', '--ops', '[{"type":"nope"}]'], EXIT.USAGE, 'INVALID_OPERATION'],
    [['apply', '--ops', 'not json'], EXIT.USAGE, 'INVALID_OPERATION'],
    [['apply', '--ops', '[{"type":"page.create","title":"x","__proto__":{}}]'], EXIT.USAGE, 'INVALID_OPERATION']
  ])('usage: %j exits %i', async (argv, exit, code) => {
    const { dir } = project();
    const r = await cli([...argv, '--project', dir, '--json']);
    expect(r.code).toBe(exit);
    expect(r.env).toMatchObject({ schemaVersion: 1, ok: false, exitCode: exit, error: { code } });
  });

  it('a folder that is no project: exit 3', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-cli-empty-'));
    dirs.push(dir);
    const r = await cli(['list', 'pages', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env).toMatchObject({ command: 'list.pages', error: { code: 'INVALID_PROJECT' } });
  });

  it('refuses what the save gate refuses, with its diagnostics, and writes nothing', async () => {
    const { dir, state } = project();
    const before = tree(dir);
    const owner = { kind: 'page', id: homeOf(state).id };
    // A card renders as its plain container once something interactive is inside it: the pipeline takes the batch,
    // and the save gate refuses what it leaves.
    const ops = [
      { type: 'node.insert', owner, parentId: null, primitive: 'row', newNodeId: 'n_card01' },
      { type: 'node.setContent', owner, nodeId: 'n_card01', field: 'link', value: { type: 'url', target: 'https://example.com' } },
      { type: 'node.insert', owner, parentId: 'n_card01', primitive: 'button', newNodeId: 'n_cardbtn' }
    ];
    for (const apply of [[], ['--apply']]) {
      const r = await cli(['apply', '--ops', JSON.stringify(ops), '--project', dir, '--json', ...apply]);
      expect(r.code).toBe(EXIT.REFUSED);
      expect(r.env).toMatchObject({ ok: false, exitCode: 4, error: { code: 'VALIDATION_REFUSED' } });
      expect((r.env!.diagnostics as Array<{ code: string }>).map((d) => d.code)).toContain('CARD_LINK_INTERACTIVE');
    }
    // An engine refusal: removing a page others link to needs somewhere for those links to go.
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const r = await cli(['pages', 'delete', about.id, '--project', dir, '--json', '--apply', '--yes']);
    expect(r.code).toBe(EXIT.REFUSED);
    expect(r.env).toMatchObject({ ok: false, exitCode: 4, error: { code: 'REFUSED' } });
    expect(tree(dir)).toEqual(before);
  });

  it.each([['--apply='], ['--apply=0'], ['--no-apply=true'], ['--apply', '--yes=0']])(
    'a switch given a value other than true or false (%s) is a usage error, never a yes',
    async (...flags) => {
      const { dir, state } = project();
      const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
      const before = tree(dir);
      const r = await cli(['pages', 'delete', about.id, '--replacement', homeOf(state).id, '--project', dir, '--json', ...flags]);
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.env).toMatchObject({ error: { code: 'USAGE' } });
      expect(tree(dir)).toEqual(before);
    }
  );

  it('a switch set to false is off: --apply=false only plans, --yes=false confirms nothing', async () => {
    const { dir, state } = project();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const before = tree(dir);
    const del = ['pages', 'delete', about.id, '--replacement', homeOf(state).id, '--project', dir, '--json'];
    expect((await cli([...del, '--apply=false', '--yes'])).env).toMatchObject({ exitCode: 0, dryRun: true, result: { status: 'planned' } });
    expect((await cli([...del, '--apply=true', '--yes=false'])).env).toMatchObject({
      exitCode: 4,
      error: { code: 'CONFIRMATION_REQUIRED' }
    });
    expect(tree(dir)).toEqual(before);
    expect((await cli([...del, '--apply=true', '--yes=true'])).env).toMatchObject({ exitCode: 0, result: { status: 'applied' } });
    expect((await readSnapshot(dir)).state.pages[about.id]).toBeUndefined();
  });

  it('counts as a removal a node or a collection field a document loses, though every file stays', () => {
    const doc = (v: unknown) => Buffer.from(JSON.stringify(v));
    const change = (before: unknown, after: unknown) => [{ path: 'siteorigin/x.json', before: doc(before), after: doc(after) }];
    // Stored as a collection document stores them, at its top; a list's cells are fields of their own, by the same names.
    const list = (...cells: string[]) => ({ type: 'list', fields: Object.fromEntries(cells.map((n) => [n, { type: 'number' }])) });
    const fields = (names: string[], cells = ['price']) => ({
      id: 'c_posts',
      fields: { items: list(...cells), ...Object.fromEntries(names.map((n) => [n, { type: 'text' }])) }
    });
    expect(removesSomething(['collection.update'], change(fields(['title', 'price']), fields(['title'])))).toBe(true);
    expect(removesSomething(['collection.update'], change(fields(['title']), fields(['title', 'price'])))).toBe(false);
    expect(removesSomething(['collection.update'], change(fields(['title']), fields(['title'], [])))).toBe(true);
    const tree = (...ids: string[]) => ({ rootIds: ids, nodes: Object.fromEntries(ids.map((i) => [i, { primitive: 'row' }])) });
    expect(removesSomething(['component.containerToSlot'], change(tree('n_a', 'n_b'), tree('n_a')))).toBe(true);
    expect(removesSomething(['node.insert'], change(tree('n_a'), tree('n_a', 'n_b')))).toBe(false);
  });

  it('a change that empties something out of a document needs --yes, and so does undoing an insert', async () => {
    const { dir, state } = project();
    const owner = { kind: 'page', id: homeOf(state).id };
    const insert = JSON.stringify([{ type: 'node.insert', owner, parentId: null, primitive: 'container', newNodeId: 'n_box01' }]);
    const made = await cli(['apply', '--ops', insert, '--project', dir, '--apply', '--json']);
    expect(made.env).toMatchObject({ result: { status: 'applied', requiresYes: false } });
    // Undoing it takes the node back out of a page that stays: no file goes, yet something is removed.
    const plan = await cli(['undo', '--project', dir, '--json']);
    expect(plan.env).toMatchObject({ result: { action: 'undo', requiresYes: true, files: [{ change: 'update' }] } });
    expect((await cli(['undo', '--project', dir, '--apply', '--json'])).env).toMatchObject({ error: { code: 'CONFIRMATION_REQUIRED' } });
    expect((await cli(['undo', '--project', dir, '--apply', '--yes'])).code).toBe(0);
  });

  it('leaves to the app what needs it: a library file, a paste, code', async () => {
    const { dir } = project();
    const add = await cli([
      'apply',
      '--ops',
      JSON.stringify([
        {
          type: 'asset.add',
          asset: { id: 'a1', name: 'x', file: 'static/assets/x.png', mime: 'image/png', bytes: 1, hash: 'h', kind: 'image', createdAt: '' }
        }
      ]),
      '--project',
      dir,
      '--json'
    ]);
    expect(add.code).toBe(EXIT.REFUSED);
    expect(add.env).toMatchObject({ error: { code: 'UNSUPPORTED_OPERATION' } });
    const code = await cli([
      'apply',
      '--ops',
      JSON.stringify([{ type: 'component.createCode', name: 'Widget', source: '<p>hi</p>', properties: {} }]),
      '--project',
      dir,
      '--json'
    ]);
    expect(code.code).toBe(EXIT.REFUSED);
    expect(code.env).toMatchObject({ error: { code: 'UNSUPPORTED_OPERATION', message: expect.stringContaining('code') } });
  });

  it('reads operations from a file or standard input', async () => {
    const { dir } = project();
    const ops = JSON.stringify([{ type: 'site.update', name: 'From stdin' }]);
    const r = await cli(['apply', '--file', '-', '--project', dir, '--apply', '--json'], ops);
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).name).toBe('From stdin');
    const file = join(dir, '..', `${relative(tmpdir(), dir)}-ops.json`);
    writeFileSync(file, JSON.stringify([{ type: 'site.update', name: 'From a file' }]));
    dirs.push(file);
    expect((await cli(['apply', '--file', file, '--project', dir, '--apply'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).name).toBe('From a file');
  });

  it('a change that changes nothing writes nothing and journals nothing', async () => {
    const { dir, state } = project();
    const r = await cli(['site', 'update', '--name', state.site.name, '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(0);
    expect(r.env).toMatchObject({ result: { status: 'unchanged', files: [] } });
    expect(existsSync(join(dir, JOURNAL_DIR))).toBe(false);
  });
});

describe('project CLI: schema', () => {
  it('lists every command and every operation type', async () => {
    const r = await cli(['schema', '--json']);
    expect(r.code).toBe(0);
    const result = r.env!.result as {
      commands: Array<{ name: string; access: string }>;
      operations: string[];
      appOnly: Array<{ type: string }>;
    };
    expect(result.commands.map((c) => c.name)).toEqual(COMMANDS.map((c) => c.name));
    expect(result.commands.find((c) => c.name === 'undo')?.access).toBe('write');
    expect(result.operations).toEqual(Object.keys(OPERATION_SCHEMAS).sort());
    expect(result.appOnly.map((a) => a.type)).toContain('asset.add');
  });

  it('gives one operation as JSON Schema', async () => {
    const r = await cli(['schema', 'page.create', '--json']);
    expect(r.code).toBe(0);
    expect(r.env).toMatchObject({
      command: 'schema',
      result: {
        operation: 'page.create',
        jsonSchema: { type: 'object', properties: { type: { const: 'page.create' } }, required: expect.arrayContaining(['type', 'title']) }
      }
    });
    expect((await cli(['schema', 'page.nope', '--json'])).code).toBe(EXIT.USAGE);
  });
});

describe('project CLI: the lock', () => {
  const lockAt = (dir: string, pid: number, host = hostname()) => {
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({ pid, host, instance: 'app-1', token: 'abcdef0123456789', started: new Date().toISOString() })
    );
  };

  it('a project open in the app: exit 6, nothing written, the lock left as it was', async () => {
    const { dir } = project();
    lockAt(dir, process.pid);
    const before = tree(dir);
    const r = await cli(['site', 'update', '--name', 'Locked', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.LOCKED);
    expect(r.env).toMatchObject({ ok: false, exitCode: 6, error: { code: 'LOCKED' } });
    expect(tree(dir)).toEqual(before);
    // Reading and planning need no lock.
    expect((await cli(['site', 'update', '--name', 'Locked', '--project', dir])).code).toBe(0);
  });

  it('another computer’s lock, however old, is never taken', async () => {
    const { dir } = project();
    lockAt(dir, 1, 'some-other-host.invalid');
    expect((await cli(['site', 'update', '--name', 'Locked', '--project', dir, '--apply'])).code).toBe(EXIT.LOCKED);
  });

  it('a lock left by a process on this computer that is gone is taken over', async () => {
    const { dir } = project();
    const gone = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }));
    lockAt(dir, gone);
    const r = await cli(['site', 'update', '--name', 'Recovered', '--project', dir, '--apply']);
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).name).toBe('Recovered');
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
  });

  it('an interrupted save of the app’s own: exit 7, nothing written', async () => {
    const { dir } = project();
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(join(dir, '.siteorigin/journal.json'), '{}');
    const r = await cli(['site', 'update', '--name', 'X', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.env).toMatchObject({ error: { code: 'INTERRUPTED' } });
  });
});

describe('project CLI: transactions', () => {
  it('writes only while every file is what the plan read; one that is not puts back the others (CONFLICT)', async () => {
    const { dir } = project();
    const snap = await readSnapshot(dir);
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const tokens = readFileSync(join(dir, 'siteorigin/tokens.json'));
    const before = tree(dir);
    const files = [
      { path: 'siteorigin/site.json', before: site, after: Buffer.from('{"changed":1}\n') },
      // Planned from bytes that are not what is on disk.
      { path: 'siteorigin/tokens.json', before: Buffer.from('stale'), after: Buffer.from('{"changed":2}\n') }
    ];
    const err = await commit(dir, files, 'apply', pushEntry({ command: 't', operations: [], at: '' }, files), async () => true).catch(
      (e) => e
    );
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).code).toBe('CONFLICT');
    expect((err as CliError).extra.paths).toEqual(['siteorigin/tokens.json']);
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
    expect(readFileSync(join(dir, 'siteorigin/tokens.json'))).toEqual(tokens);
    expect((await readHistory(dir)).entries).toEqual([]);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
    void snap;
    const after = tree(dir);
    for (const k of Object.keys(after)) if (!k.startsWith('.siteorigin')) expect(after[k]).toBe(before[k]);
  });

  it('a lock lost part way leaves what was written, and its record, for undo to put back (LOCKED)', async () => {
    const { dir } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const tokens = readFileSync(join(dir, 'siteorigin/tokens.json'));
    const files = [
      { path: 'siteorigin/site.json', before: site, after: Buffer.from('{"changed":1}\n') },
      { path: 'siteorigin/tokens.json', before: tokens, after: Buffer.from('{"changed":2}\n') }
    ];
    let asked = 0;
    let tokensWrittenWhenLost = false;
    const err = await commit(
      dir,
      files,
      'apply',
      pushEntry({ command: 't', operations: [], at: '' }, files),
      // Lost once the first file has its new bytes: the second is never written, and the first is left for undo.
      async () => {
        asked++;
        if (!readFileSync(join(dir, 'siteorigin/site.json')).equals(files[0].after)) return true;
        tokensWrittenWhenLost ||= !readFileSync(join(dir, 'siteorigin/tokens.json')).equals(tokens);
        return false;
      }
    ).catch((e) => e);
    expect((err as CliError).code).toBe('LOCKED');
    expect(asked).toBeGreaterThanOrEqual(3);
    expect(tokensWrittenWhenLost).toBe(false);
    // Whoever holds the project now may have made the same change again: a displaced CLI writes nothing more.
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(files[0].after);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(true);
    expect((await cli(['undo', '--project', dir, '--apply', '--json'])).code).toBe(EXIT.OK);
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
    expect(readFileSync(join(dir, 'siteorigin/tokens.json'))).toEqual(tokens);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
  });

  it('a project changed anywhere after it was read is a conflict, even a file the change does not write', async () => {
    const { dir, state } = project();
    const snap = await readSnapshot(dir);
    await expect(checkUnchanged(snap)).resolves.toBeUndefined();
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    writeFileSync(join(dir, `siteorigin/pages/${contact.id}.json`), JSON.stringify({ ...contact, title: 'Elsewhere' }, null, 2));
    await expect(checkUnchanged(snap)).rejects.toMatchObject({
      code: 'CONFLICT',
      extra: { paths: [`siteorigin/pages/${contact.id}.json`] }
    });
  });

  it('a change cut short is reported (exit 7) until undo --apply puts its files back', async () => {
    const { dir } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const written = Buffer.from('{"half":"written"}\n');
    // What a process killed after its first replacement leaves.
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    writeFileSync(
      join(dir, JOURNAL_DIR, 'pending.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'deadbeef',
        action: 'apply',
        files: [{ path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha(written) }]
      })
    );
    writeFileSync(join(dir, 'siteorigin/site.json'), written);
    const blocked = await cli(['pages', 'create', '--title', 'New', '--project', dir, '--json']);
    expect(blocked.code).toBe(EXIT.INTERRUPTED);
    expect(blocked.env).toMatchObject({ error: { code: 'INTERRUPTED', paths: ['siteorigin/site.json'] } });
    const doctor = await cli(['doctor', '--project', dir, '--json']);
    expect(doctor.code).toBe(EXIT.INTERRUPTED);
    const plan = await cli(['undo', '--project', dir, '--json']);
    expect(plan.code).toBe(0);
    expect(plan.env).toMatchObject({
      dryRun: true,
      result: { action: 'recover', status: 'planned', files: [{ path: 'siteorigin/site.json', change: 'update' }] }
    });
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(written);
    expect((await cli(['undo', '--project', dir, '--apply'])).code).toBe(0);
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
    expect((await cli(['pages', 'create', '--title', 'New', '--project', dir])).code).toBe(0);
  });
});

describe('project CLI: undo', () => {
  it('puts back the exact bytes the change replaced, newest first', async () => {
    const { dir } = project();
    // Formatted by hand: an undo puts back these bytes, not the app's formatting of them.
    const site = join(dir, 'siteorigin/site.json');
    writeFileSync(site, JSON.stringify(JSON.parse(readFileSync(site, 'utf8'))));
    const start = tree(dir);
    expect((await cli(['site', 'update', '--name', 'One', '--project', dir, '--apply'])).code).toBe(0);
    expect((await cli(['tokens', 'set', 'color.brand', '#123456', '--project', dir, '--apply'])).code).toBe(0);
    expect((await readHistory(dir)).entries.map((e) => e.command)).toEqual(['site.update', 'tokens.set']);
    const undoTokens = await cli(['undo', '--project', dir, '--apply', '--json']);
    expect(undoTokens.env).toMatchObject({ result: { action: 'undo', status: 'applied', operations: ['token.set'] } });
    expect((await cli(['undo', '--project', dir, '--apply'])).code).toBe(0);
    const after = tree(dir);
    for (const k of Object.keys(start)) expect(after[k]).toBe(start[k]);
    const none = await cli(['undo', '--project', dir, '--json']);
    expect(none.env).toMatchObject({ ok: true, result: { status: 'nothingToUndo' } });
  });

  it('refuses (exit 5) when a file was changed since, and keeps the entry', async () => {
    const { dir } = project();
    expect((await cli(['site', 'update', '--name', 'One', '--project', dir, '--apply'])).code).toBe(0);
    const site = join(dir, 'siteorigin/site.json');
    writeFileSync(site, readFileSync(site, 'utf8').replace('"One"', '"Two"'));
    const r = await cli(['undo', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.CONFLICT);
    expect(r.env).toMatchObject({ error: { code: 'CONFLICT', paths: ['siteorigin/site.json'] } });
    expect((await readHistory(dir)).entries).toHaveLength(1);
  });

  it('refuses an undo the project has come to depend on (a component placed since it was made)', async () => {
    const { dir } = project();
    const made = await cli(['components', 'create', '--name', 'Note', '--project', dir, '--apply', '--json']);
    expect(made.code).toBe(0);
    const definitionId = (made.env!.result as { results: Array<{ definitionId: string }> }).results[0].definitionId;
    // The app places it on a page, writing only that page.
    const { state } = await readSnapshot(dir);
    const home = homeOf(state);
    const placed = applyOperations(state, [{ type: 'node.insert', owner: { kind: 'page', id: home.id }, definitionId }]).state;
    const path = `siteorigin/pages/${home.id}.json`;
    writeFileSync(join(dir, path), stateToDocs(placed).get(path)!);
    const r = await cli(['undo', '--project', dir, '--apply', '--yes', '--json']);
    expect(r.code).toBe(EXIT.REFUSED);
    expect(r.env).toMatchObject({ error: { code: 'VALIDATION_REFUSED' } });
    expect(existsSync(join(dir, `siteorigin/components/${definitionId}/component.json`))).toBe(true);
  });

  it('undoing the deletion of a code component puts its source back byte for byte, and the app reads it from there', async () => {
    const { dir, state } = project();
    const ops = [{ type: 'component.createCode', name: 'Widget', source: '<p>hi</p>\n', properties: {} }] as never;
    const made = applyOperations(state, ops, { author: 'user' }).state;
    writeDocs(dir, stateToDocs(made));
    const def = Object.values(made.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
    const start = tree(dir);
    const gone = await cli(['components', 'delete', def.id, '--project', dir, '--apply', '--yes', '--json']);
    expect(gone.code).toBe(0);
    expect(existsSync(join(dir, def.sourcePath!))).toBe(false);
    expect((await cli(['undo', '--project', dir, '--apply', '--yes'])).code).toBe(0);
    const after = Object.entries(tree(dir)).filter(([p]) => !p.split(sep).join('/').startsWith(`${JOURNAL_DIR}/`));
    expect(Object.fromEntries(after)).toEqual(start);
    // No compiled copy is needed: the app reads a code component from its source, as for any project it opens.
    const s = await ProjectSession.openReadOnly(dir, { reason: 'open elsewhere', canUnlock: true } as ReadOnlyInfo);
    try {
      expect(s.state.components[def.id]).toMatchObject({ kind: 'code', source: '<p>hi</p>\n', sourcePath: def.sourcePath });
    } finally {
      await s.close();
    }
  });

  it(`keeps the last ${MAX_ENTRIES} changes`, async () => {
    const { dir } = project();
    for (let i = 0; i <= MAX_ENTRIES; i++)
      expect((await cli(['site', 'update', '--name', `Name ${i}`, '--project', dir, '--apply'])).code).toBe(0);
    const history = await readHistory(dir);
    expect(MAX_ENTRIES).toBe(20);
    expect(history.entries).toHaveLength(20);
    // The newest are kept: the oldest left is the second change, made over the first one's name.
    // The newest twenty, oldest first: each made over the name before it.
    const names = history.entries.map((e) => {
      const site = e.files.find((f) => f.path === 'siteorigin/site.json')!;
      return JSON.parse(Buffer.from(site.before!, 'base64').toString()).name as string;
    });
    expect(names).toEqual(Array.from({ length: 20 }, (_, i) => `Name ${i}`));
    // The journal is the user's own: private to them.
    if (process.platform !== 'win32') expect(statSync(join(dir, JOURNAL_DIR, 'history.json')).mode & 0o777).toBe(0o600);
  });
});

describe('project CLI: review fixes', () => {
  it('a document that stops reading between the plan and the write is a conflict (exit 5), not a damaged project', async () => {
    const { dir } = project();
    const snap = await readSnapshot(dir);
    writeFileSync(join(dir, 'siteorigin/tokens.json'), '{');
    await expect(checkUnchanged(snap)).rejects.toMatchObject({ code: 'CONFLICT', extra: { paths: ['siteorigin/tokens.json'] } });
  });

  it('a lock file a killed command left empty is taken over once it has sat for a minute', async () => {
    const { dir } = project();
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    const lock = join(dir, '.siteorigin/lock.json');
    writeFileSync(lock, '');
    expect((await cli(['site', 'update', '--name', 'X', '--project', dir, '--apply'])).code).toBe(EXIT.LOCKED);
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    expect((await cli(['site', 'update', '--name', 'X', '--project', dir, '--apply'])).code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });

  it('undo stops where Content mode was turned on', async () => {
    const { dir } = project();
    expect((await cli(['tokens', 'set', 'color.brand', '#123456', '--project', dir, '--apply'])).code).toBe(0);
    const manifest = join(dir, 'siteorigin.project.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), editingMode: 'content' }, null, 2));
    const r = await cli(['undo', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.REFUSED);
    expect(r.env).toMatchObject({ error: { code: 'REFUSED', message: expect.stringContaining('Content mode') } });
    expect((await readHistory(dir)).entries).toHaveLength(1);
  });

  it('the app will not open, or start a preview for, a project with a CLI change cut short', async () => {
    const { dir } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    // Written by the change: the same document, laid out differently.
    const written = Buffer.from(JSON.stringify(JSON.parse(site.toString('utf8'))) + '\n');
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    writeFileSync(
      join(dir, JOURNAL_DIR, 'pending.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'cafef00d',
        action: 'apply',
        files: [{ path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha(written) }]
      })
    );
    writeFileSync(join(dir, 'siteorigin/site.json'), written);
    expect(await ProjectSession.previewBeforeOpen(dir)).toMatch(/CLI/);
    await expect(ProjectSession.open(dir, 'test')).rejects.toThrow(CLI_CHANGE_CUT_SHORT);
    // Put back, it opens.
    await expect(ProjectSession.openReadOnly(dir, { reason: 'open elsewhere', canUnlock: true } as ReadOnlyInfo)).rejects.toThrow(
      CLI_CHANGE_CUT_SHORT
    );
    expect((await cli(['undo', '--project', dir, '--apply'])).code).toBe(0);
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
    expect(await ProjectSession.previewBeforeOpen(dir)).toBeNull();
  });

  it('a record whose files all hold what they held before lets the CLI write on; the app still waits for undo', async () => {
    const { dir } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    // Left by a process that lost the lock and put its one file back.
    writeFileSync(
      join(dir, JOURNAL_DIR, 'pending.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'feedf00d',
        action: 'apply',
        files: [{ path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha('{}') }]
      })
    );
    expect((await cli(['doctor', '--project', dir])).code).toBe(0);
    // The app cannot tell it from a live change by a CLI its Unlock displaced.
    expect(await ProjectSession.previewBeforeOpen(dir)).toMatch(/CLI/);
    expect(await cliJournalMark(dir)).toBeNull();
    // Undo finishes it, with nothing to write, rather than undoing an earlier change.
    expect((await cli(['undo', '--project', dir, '--json'])).env).toMatchObject({ result: { action: 'recover', files: [] } });
    expect((await cli(['site', 'update', '--name', 'Settled', '--project', dir, '--apply'])).code).toBe(0);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
    expect(await ProjectSession.previewBeforeOpen(dir)).toBeNull();
  });

  it('the journal mark moves when a record is made and removed again', async () => {
    const { dir } = project();
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    const before = await cliJournalMark(dir);
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(dir, JOURNAL_DIR, 'pending.json'), '{}');
    rmSync(join(dir, JOURNAL_DIR, 'pending.json'));
    expect(await cliJournalMark(dir)).not.toBe(before);
  });

  it('recovery lets go of its own record only, never one a later change wrote', async () => {
    const { dir } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const record = (id: string) => ({
      schemaVersion: 1,
      id,
      action: 'apply' as const,
      files: [{ path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha(site) }]
    });
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    writeFileSync(join(dir, JOURNAL_DIR, 'pending.json'), JSON.stringify(record('b0b0b0b0')));
    await recover(dir, record('a0a0a0a0'), async () => true);
    expect(JSON.parse(readFileSync(join(dir, JOURNAL_DIR, 'pending.json'), 'utf8')).id).toBe('b0b0b0b0');
    // Nor its own once the lock has gone; with the lock, its own it lets go of.
    // Lost after the files were looked at: at the record's own cleanup.
    let asked = 0;
    await expect(recover(dir, record('b0b0b0b0'), async () => asked++ === 0)).rejects.toMatchObject({ code: 'LOCKED' });
    expect(asked).toBe(2);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(true);
    await recover(dir, record('b0b0b0b0'), async () => true);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('a journal record that is not a plain file is damaged, never waited on', async () => {
    const { dir } = project();
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    const pending = join(dir, JOURNAL_DIR, 'pending.json');
    execFileSync('mkfifo', [pending]);
    expect((await cli(['doctor', '--project', dir, '--json'])).code).toBe(EXIT.INTERRUPTED);
    expect(await ProjectSession.previewBeforeOpen(dir)).toMatch(/CLI/);
    // Nor a link to one that reads.
    rmSync(pending);
    writeFileSync(join(dir, 'elsewhere.json'), '{}');
    symlinkSync(join(dir, 'elsewhere.json'), pending);
    expect((await cli(['doctor', '--project', dir, '--json'])).code).toBe(EXIT.INTERRUPTED);
  });
});

describe('project CLI: a second review', () => {
  const cutShort = (dir: string) => {
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    writeFileSync(
      join(dir, JOURNAL_DIR, 'pending.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'deadbeef',
        action: 'apply',
        files: [{ path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha('{}') }]
      })
    );
    writeFileSync(join(dir, 'siteorigin/site.json'), '{}');
  };

  it('an option named for something every object inherits is no option, and confirms nothing', async () => {
    const { dir, state } = project();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const before = tree(dir);
    const r = await cli([
      'pages',
      'delete',
      about.id,
      '--replacement',
      homeOf(state).id,
      '--__proto__',
      '{"apply":true,"yes":true}',
      '--project',
      dir,
      '--json'
    ]);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.env).toMatchObject({ command: 'pages.delete', error: { code: 'USAGE' } });
    expect(tree(dir)).toEqual(before);
    expect((await cli(['site', 'update', '--constructor', '{}', '--project', dir])).code).toBe(EXIT.USAGE);
  });

  it('refuses arguments that leave which value is meant to chance', async () => {
    const { dir, state } = project();
    const before = tree(dir);
    const home = homeOf(state).id;
    const ops = JSON.stringify([{ type: 'site.update', name: 'Ops' }]);
    for (const argv of [
      // A value that is the next option: the option is not taken for the value.
      ['site', 'update', '--name', '--apply'],
      ['site', 'update', '--name', 'One', '--name', 'Two', '--apply'],
      ['apply', '--ops', ops, '--file', '-', '--apply'],
      ['apply', '--operations', ops, '--ops', ops, '--apply'],
      ['pages', 'update', home, '--page-id', home, '--title', 'Twice', '--apply']
    ]) {
      const r = await cli([...argv, '--project', dir, '--json'], ops);
      expect(r.code, argv.join(' ')).toBe(EXIT.USAGE);
      expect(r.env, argv.join(' ')).toMatchObject({ ok: false, command: argv[0] === 'apply' ? 'apply' : `${argv[0]}.${argv[1]}` });
    }
    expect(tree(dir)).toEqual(before);
    // A value that starts with -- is given inline.
    const odd = await cli(['site', 'update', '--name=--odd', '--project', dir, '--json']);
    expect(odd.code).toBe(0);
    expect(odd.env).toMatchObject({ dryRun: true, result: { status: 'planned' } });
  });

  it('an error in the arguments still names the command', async () => {
    const { dir } = project();
    const r = await cli(['apply', '--ops', 'not json', '--project', dir, '--json']);
    expect(r.env).toMatchObject({ command: 'apply', ok: false, error: { code: 'INVALID_OPERATION' } });
    expect((await cli(['frobnicate', '--json'])).env).toMatchObject({ command: null });
  });

  it('converting a library image is left to the app (exit 4)', async () => {
    const { dir } = project();
    const op = {
      type: 'asset.convert',
      assetId: 'a1',
      file: 'static/assets/x.webp',
      mime: 'image/webp',
      bytes: 1,
      hash: 'a'.repeat(64),
      width: 1,
      height: 1
    };
    const r = await cli(['apply', '--ops', JSON.stringify([op]), '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.REFUSED);
    expect(r.env).toMatchObject({ error: { code: 'UNSUPPORTED_OPERATION' } });
    const schema = (await cli(['schema', '--json'])).env!.result as { appOnly: Array<{ type: string }> };
    expect(schema.appOnly.map((o) => o.type)).toContain('asset.convert');
  });

  it("a grouping or a term a change drops needs --yes; an entry filed under fewer terms doesn't", () => {
    const path = 'siteorigin/collections/news/collection.json';
    const doc = (o: unknown) => Buffer.from(JSON.stringify(o));
    const grouping = (terms: Record<string, unknown>) => doc({ settings: { taxonomies: { cat: { label: 'Category', terms } } } });
    const both = grouping({ a: { label: 'A' }, b: { label: 'B' } });
    expect(removesSomething(['collection.update'], [{ path, before: both, after: grouping({ a: { label: 'A' } }) }])).toBe(true);
    expect(removesSomething(['collection.update'], [{ path, before: both, after: doc({ settings: { taxonomies: {} } }) }])).toBe(true);
    // A term renamed keeps its ID.
    const renamed = grouping({ a: { label: 'Renamed' }, b: { label: 'B' } });
    expect(removesSomething(['collection.update'], [{ path, before: both, after: renamed }])).toBe(false);
    const entry = (ids: string[]) => doc({ id: 'e1', terms: { cat: ids } });
    expect(removesSomething(['entry.update'], [{ path, before: entry(['a', 'b']), after: entry(['a']) }])).toBe(false);
  });

  it('a file that came to hold what the change writes after the read is a conflict, not left out of the change', async () => {
    const { dir, state } = project();
    const snap = await readSnapshot(dir);
    const ops = parseOperations([{ type: 'site.update', name: 'Moved' }]);
    const after = stateToDocs(applyOperations(state, ops, { author: 'user' }).state).get('siteorigin/site.json')!;
    writeFileSync(join(dir, 'siteorigin/site.json'), after);
    await expect(planOperations(snap, ops)).rejects.toMatchObject({ code: 'CONFLICT', extra: { paths: ['siteorigin/site.json'] } });
  });

  it('a list is never read from a change cut short (exit 7)', async () => {
    const { dir } = project();
    cutShort(dir);
    const r = await cli(['list', 'pages', '--project', dir, '--json']);
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.env).toMatchObject({ result: null, error: { code: 'INTERRUPTED' } });
  });

  it('a record of a change while someone holds the lock is a change still being made: exit 6, not 7', async () => {
    const { dir } = project();
    cutShort(dir);
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({
        pid: process.pid,
        host: hostname(),
        instance: 'cli-1',
        token: 'abcdef0123456789',
        started: new Date().toISOString()
      })
    );
    for (const argv of [['pages', 'create', '--title', 'New'], ['list', 'pages'], ['doctor']]) {
      const r = await cli([...argv, '--project', dir, '--json']);
      expect(r.code, argv.join(' ')).toBe(EXIT.LOCKED);
      expect(r.env, argv.join(' ')).toMatchObject({ error: { code: 'LOCKED' } });
    }
  });

  it('a cut-short change with one file changed since by something else still puts back every other file', async () => {
    const { dir, state } = project();
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const pagePath = `siteorigin/pages/${about.id}.json`;
    const page = readFileSync(join(dir, pagePath));
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    writeFileSync(
      join(dir, JOURNAL_DIR, 'pending.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'deadbeef',
        action: 'apply',
        files: [
          { path: pagePath, before: page.toString('base64'), beforeSha256: sha(page), afterSha256: null },
          { path: 'siteorigin/site.json', before: site.toString('base64'), beforeSha256: sha(site), afterSha256: sha('{}') }
        ]
      })
    );
    // The change deleted the page and was cut short; since then something else wrote a third version of site.json.
    rmSync(join(dir, pagePath));
    writeFileSync(join(dir, 'siteorigin/site.json'), '{"third":true}');
    // The dry run says so before anything is written.
    const dry = await cli(['undo', '--project', dir, '--json']);
    expect(dry.code).toBe(EXIT.OK);
    expect(dry.env).toMatchObject({ result: { action: 'recover', leftAsIs: ['siteorigin/site.json'], files: [{ path: pagePath }] } });
    const r = await cli(['undo', '--project', dir, '--apply', '--yes', '--json']);
    expect(r.code).toBe(EXIT.CONFLICT);
    expect(r.env).toMatchObject({
      error: { code: 'CONFLICT', paths: ['siteorigin/site.json'], message: expect.stringContaining(`delete ${JOURNAL_DIR}/pending.json`) }
    });
    expect(readFileSync(join(dir, pagePath))).toEqual(page);
    expect(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')).toBe('{"third":true}');
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(true);
    // Put right by hand after the plan was shown: the plan is no longer the one that will run, so it is planned again.
    const shown = await planUndo(dir);
    writeFileSync(join(dir, 'siteorigin/site.json'), site);
    expect(sameUndo(shown, await planUndo(dir))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('never reads or writes a journal folder that is a link to somewhere else', async () => {
    const { dir } = project();
    const other = mkdtempSync(join(tmpdir(), 'so-cli-other-'));
    dirs.push(other);
    writeFileSync(join(other, 'history.json'), 'theirs');
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    symlinkSync(other, join(dir, JOURNAL_DIR), 'dir');
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const r = await cli(['site', 'update', '--name', 'Linked', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env).toMatchObject({ error: { code: 'INVALID_PROJECT', paths: [JOURNAL_DIR] } });
    expect(readdirSync(other)).toEqual(['history.json']);
    expect(readFileSync(join(other, 'history.json'), 'utf8')).toBe('theirs');
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
  });

  it('undo in a folder that is no project says so (exit 3)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-cli-empty-'));
    dirs.push(dir);
    const r = await cli(['undo', '--project', dir, '--apply', '--json']);
    expect(r.code).toBe(EXIT.INVALID_PROJECT);
    expect(r.env).toMatchObject({ error: { code: 'INVALID_PROJECT' } });
  });

  it('a change put back whole after a failure moves the journal mark, whatever the folder time says', async () => {
    const { dir } = project();
    mkdirSync(join(dir, JOURNAL_DIR), { recursive: true });
    // A file system whose clock is too coarse to show the record made and removed.
    const pin = () => utimesSync(join(dir, JOURNAL_DIR), 1_700_000_000, 1_700_000_000);
    pin();
    const before = await cliJournalMark(dir);
    const site = readFileSync(join(dir, 'siteorigin/site.json'));
    const files = [
      { path: 'siteorigin/site.json', before: site, after: Buffer.from('{"changed":1}\n') },
      { path: 'siteorigin/tokens.json', before: Buffer.from('stale'), after: Buffer.from('{"changed":2}\n') }
    ];
    const err = await commit(dir, files, 'apply', pushEntry({ command: 't', operations: [], at: '' }, files), async () => true).catch(
      (e) => e
    );
    expect((err as CliError).code).toBe('CONFLICT');
    expect(readFileSync(join(dir, 'siteorigin/site.json'))).toEqual(site);
    pin();
    const after = await cliJournalMark(dir);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it('a file another program replaces while a rename Windows refused waits is a conflict (exit 5), not a failure', async () => {
    const { dir } = project();
    const site = join(dir, 'siteorigin/site.json');
    const was = readFileSync(site);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const real = fsp.rename.bind(fsp);
    let refused = false;
    const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (!refused && String(to).endsWith(join('siteorigin', 'site.json'))) {
        refused = true;
        // The same bytes, saved again by another program while the rename waits.
        writeFileSync(site, was);
        const t = new Date(Date.now() + 5000);
        utimesSync(site, t, t);
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      return real(from, to);
    });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const r = await cli(['site', 'update', '--name', 'Busy', '--project', dir, '--apply', '--json']);
      expect(refused).toBe(true);
      expect(r.code).toBe(EXIT.CONFLICT);
      expect(r.env).toMatchObject({ error: { code: 'CONFLICT', paths: ['siteorigin/site.json'] } });
    } finally {
      Object.defineProperty(process, 'platform', platform);
      spy.mockRestore();
    }
    expect(readFileSync(site)).toEqual(was);
    expect(existsSync(join(dir, JOURNAL_DIR, 'pending.json'))).toBe(false);
  });
});

describe('project CLI: installed themes (#5059)', () => {
  // Loading the themes replaces the registered ones: each test starts from the committed releases again.
  afterEach(() => restorePacks());

  /** Folders for the app's user data and for a project on the signed release "studio" installed there. */
  async function installed() {
    const userData = mkdtempSync(join(tmpdir(), 'so-cli-user-'));
    const dir = mkdtempSync(join(tmpdir(), 'so-cli-installed-'));
    dirs.push(userData, dir);
    const release = writeSignedRelease(join(userData, 'packs'));
    const state = await projectOnRelease(release.dir);
    writeDocs(dir, stateToDocs(state));
    return { userData, dir, release, state };
  }

  /** The CLI as main runs it: the releases this checkout ships, and the installed ones read from `userData`. */
  const reading = (userData: string): CliOptions => ({
    loadThemes: (themesDir) => loadCliThemes({ resources: ROOT, themesDir, env: { SITEORIGIN_USER_DATA: userData } })
  });

  it('checks and changes a project on an installed signed release, read from the app’s user data or a folder named for it', async () => {
    const { userData, dir, release, state } = await installed();
    expect(state.themeLock.theme).toEqual({ id: 'studio', version: '1.0.0', digest: release.digest });
    const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
    try {
      const doctor = await cli(['doctor', '--project', dir, '--json'], '', reading(userData));
      expect((doctor.env!.diagnostics as Array<{ severity: string }>).filter((d) => d.severity === 'error')).toEqual([]);
      expect(doctor).toMatchObject({ code: EXIT.OK, env: { ok: true, result: { themeId: 'studio', counts: { error: 0 } } } });
      // A plan goes through the save gate with the theme's own code, which the release brings and the loader checked.
      const plan = await cli(['pages', 'create', '--title', 'Services', '--project', dir, '--json'], '', reading(userData));
      expect(plan).toMatchObject({ code: EXIT.OK, env: { dryRun: true, result: { status: 'planned' } } });
      const made = await cli(['pages', 'create', '--title', 'Services', '--project', dir, '--apply', '--json'], '', reading(userData));
      expect(made).toMatchObject({ code: EXIT.OK, env: { result: { status: 'applied' } } });

      // The same release in a folder named on the command line, read in place of the app's installed themes.
      const elsewhere = mkdtempSync(join(tmpdir(), 'so-cli-themes-'));
      const empty = mkdtempSync(join(tmpdir(), 'so-cli-user-'));
      dirs.push(elsewhere, empty);
      const copy = writeSignedRelease(elsewhere).dir;
      const manifest = join(copy, 'pack.json');
      writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"Studio"', '"Studio, rebuilt"'));
      signRelease(copy);
      expect((await cli(['doctor', '--project', dir, '--json'], '', reading(empty))).code).toBe(EXIT.INVALID_PROJECT);
      // Another copy of the release the project pins (its digest differs), so the pin says so.
      const other = await cli(['doctor', '--project', dir, '--themes-dir', elsewhere, '--json'], '', reading(empty));
      expect(other.env!.diagnostics).toEqual([
        { severity: 'error', code: 'THEME_UNAVAILABLE', message: expect.stringContaining('is a different copy') }
      ]);
      rmSync(join(elsewhere, 'studio'), { recursive: true });
      cpSync(release.dir, join(elsewhere, 'studio'), { recursive: true });
      const named = await cli(['doctor', '--project', dir, `--themes-dir=${elsewhere}`, '--json'], '', reading(empty));
      expect(named).toMatchObject({ code: EXIT.OK, env: { ok: true } });
      // A newer release is taken for an older pin.
      writeSignedRelease(elsewhere, 'studio', '1.1.0');
      expect((await cli(['doctor', '--project', dir, '--themes-dir', elsewhere, '--json'], '', reading(empty))).code).toBe(EXIT.OK);
    } finally {
      untrust();
    }
  });

  it('names the theme, the release and how to get it when it is not there, or not loaded, and why', async () => {
    const { userData, dir, release } = await installed();
    // Signed by a key the app does not trust: refused, with the loader's reason.
    const refused = await cli(['doctor', '--project', dir, '--json'], '', reading(userData));
    expect(refused.code).toBe(EXIT.INVALID_PROJECT);
    expect(refused.env!.diagnostics).toEqual([
      {
        severity: 'error',
        code: 'THEME_UNAVAILABLE',
        message: expect.stringMatching(
          new RegExp(
            `^This project uses the theme "studio" 1\\.0\\.0, so the siteorigin CLI cannot check or change it\\. The release in ${release.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} could not be loaded: .*does not trust.* Install 1\\.0\\.0 or a newer release of "studio" in SiteOrigin Builder, or name a folder that holds it with --themes-dir <folder>, and run the command again\\.$`
          )
        )
      }
    ]);
    // Changed after it was signed, under a trusted key: refused too, and a plan is refused with the same words.
    const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
    try {
      const manifest = join(release.dir, 'pack.json');
      writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"Studio"', '"Studio, changed"'));
      const plan = await cli(['pages', 'create', '--title', 'Services', '--project', dir, '--json'], '', reading(userData));
      expect(plan).toMatchObject({
        code: EXIT.INVALID_PROJECT,
        env: { ok: false, error: { code: 'THEME_UNAVAILABLE', message: expect.stringContaining('does not match the pack') } }
      });
      // Not installed at all.
      rmSync(release.dir, { recursive: true });
      const absent = await cli(['doctor', '--project', dir], '', reading(userData));
      expect(absent.code).toBe(EXIT.INVALID_PROJECT);
      expect(absent.out).toContain(
        'This project uses the theme "studio" 1.0.0, so the siteorigin CLI cannot check or change it. It is not installed in SiteOrigin Builder. Install 1.0.0 or a newer release of "studio" in SiteOrigin Builder, or name a folder that holds it with --themes-dir <folder>, and run the command again.'
      );
      // Set aside by an install of another release that has not finished: the app finishes or undoes it as it starts.
      mkdirSync(join(userData, 'packs', '.old-studio-0123456789ab'));
      const aside = await cli(['doctor', '--project', dir], '', reading(userData));
      expect(aside.code).toBe(EXIT.INVALID_PROJECT);
      expect(aside.out).toContain(
        'This project uses the theme "studio" 1.0.0, so the siteorigin CLI cannot check or change it. SiteOrigin Builder is part way through installing a release of it, or was stopped while it did: open SiteOrigin Builder, which finishes or undoes that install, and run the command again.'
      );
      rmSync(join(userData, 'packs', '.old-studio-0123456789ab'), { recursive: true });
      const named = await cli(['doctor', '--project', dir, '--themes-dir', userData, '--json'], '', reading(userData));
      expect(named.env!.diagnostics).toEqual([
        {
          severity: 'error',
          code: 'THEME_UNAVAILABLE',
          message: expect.stringContaining(`It is not in ${userData}, the folder named with --themes-dir.`)
        }
      ]);
    } finally {
      untrust();
    }
  });

  it("looks for the installed themes in the app's user data, where Electron puts it on each platform", () => {
    expect(appUserData({ SITEORIGIN_USER_DATA: '/data/so' }, 'darwin', '/home/a')).toBe(resolve('/data/so'));
    expect(appUserData({ SITEORIGIN_USER_DATA: 'so-data' }, 'linux', '/home/a')).toBe(resolve('so-data'));
    expect(appUserData({}, 'darwin', '/Users/a')).toBe(join('/Users/a', 'Library', 'Application Support', 'SiteOrigin Builder'));
    expect(appUserData({}, 'linux', '/home/a')).toBe(join('/home/a', '.config', 'SiteOrigin Builder'));
    expect(appUserData({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/a')).toBe(join('/xdg', 'SiteOrigin Builder'));
    expect(appUserData({ APPDATA: '/roaming' }, 'win32', '/home/a')).toBe(join('/roaming', 'SiteOrigin Builder'));
    expect(appUserData({}, 'win32', '/home/a')).toBe(join('/home/a', 'AppData', 'Roaming', 'SiteOrigin Builder'));
  });

  it('refuses a --themes-dir that is no folder of releases, given twice, or with no value; help and the schema read no themes', async () => {
    const { userData, dir, release } = await installed();
    const usage = async (argv: string[], message: string) => {
      const r = await cli([...argv, '--json'], '', reading(userData));
      expect(r).toMatchObject({ code: EXIT.USAGE, env: { ok: false, error: { code: 'USAGE', message } } });
    };
    await usage(
      ['doctor', '--project', dir, '--themes-dir', join(userData, 'nowhere')],
      `--themes-dir names ${join(userData, 'nowhere')}, which is not a folder.`
    );
    await usage(
      ['doctor', '--project', dir, '--themes-dir', release.dir],
      `--themes-dir names ${release.dir}, which is one theme release: name the folder it is in, which holds each release in a folder of its own.`
    );
    await usage(['doctor', '--project', dir, '--themes-dir', userData, '--themes-dir', userData], '--themes-dir is given twice.');
    await usage(
      ['doctor', '--project', dir, '--themes-dir'],
      '--themes-dir needs a folder (give one that starts with -- as --themes-dir=<folder>).'
    );
    let loads = 0;
    const counted: CliOptions = { loadThemes: async () => void loads++ };
    expect((await cli(['help'], '', counted)).code).toBe(EXIT.OK);
    expect((await cli(['schema', '--json'], '', counted)).code).toBe(EXIT.OK);
    expect(loads).toBe(0);
    expect((await cli(['list', 'pages', '--project', dir, '--json'], '', counted)).code).toBe(EXIT.OK);
    expect(loads).toBe(1);
  });
});
