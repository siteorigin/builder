/**
 * A publish's own scripts (#4560), as runPublishHooks runs them: through the app's npm on its own Node, in the folder it
 * is given, one after another, each only the script named (never npm's `pre` and `post` scripts around it), stopping
 * at the first that fails, with what it said last; a script a run before it changed is not run; and the environment
 * they get holds nothing the app keeps secret.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  promises as fsPromises,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PUBLISH_HOOKS_MAX, publishHooksProblem } from '@shared/hosting';
import { bindingOk } from '../../src/main/hosting/binding';
import {
  declaredScripts,
  linkChanged,
  PUBLISH_HOOK_MAX_OUTPUT,
  PUBLISH_HOOK_TIMEOUT_MS,
  publishHookEnv,
  readPackageJson,
  runPublishHooks,
  stagedLinks,
  type PublishHooksRun
} from '../../src/main/hosting/publish-hooks';
import { runProjectTests } from '../../src/main/runtime/project-tests';

const npmCli = join(dirname(createRequire(import.meta.url).resolve('npm/package.json')), 'bin', 'npm-cli.js');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A staged project (in a staging folder of its own) whose package.json declares `scripts`, with the files they run. */
function staged(scripts: Record<string, string>, files: Record<string, string> = {}): string {
  const staging = mkdtempSync(join(tmpdir(), 'so-publish-hooks-'));
  dirs.push(staging);
  const dir = join(staging, 'project');
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'site', private: true, type: 'module', scripts }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

const SECRET = 'sk-live-0123456789abcdefghijklmnop';

async function run(
  dir: string,
  names: string[],
  over: Partial<PublishHooksRun> = {},
  phase: 'beforePublish' | 'afterPublish' = 'beforePublish',
  home = process.env.HOME ?? tmpdir()
) {
  const pinned = declaredScripts(await readPackageJson(dir));
  return runPublishHooks(phase, names, {
    dir,
    pinned,
    env: publishHookEnv(
      { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8' },
      { publishEnv: 'production', destination: 'netlify:bookshop' },
      [SECRET]
    ),
    npmCli,
    execPath: process.execPath,
    signal: new AbortController().signal,
    run: runProjectTests,
    redact: (t) => t.split(SECRET).join('••••'),
    ...over
  });
}

describe('a publish’s own scripts', () => {
  it('runs each named script in order, in the folder given, with what is being published, and nothing around it', async () => {
    const dir = staged(
      { first: 'node first.mjs', prefirst: 'node pre.mjs', postfirst: 'node pre.mjs', second: 'node second.mjs' },
      {
        'first.mjs':
          "import { appendFileSync } from 'node:fs';\nappendFileSync('ran.txt', 'first ' + process.env.SITEORIGIN_PUBLISH_ENV + ' ' + process.env.SITEORIGIN_PUBLISH_DESTINATION + '\\n');\n",
        'second.mjs': "import { appendFileSync } from 'node:fs';\nappendFileSync('ran.txt', 'second\\n');\n",
        'pre.mjs': "import { appendFileSync } from 'node:fs';\nappendFileSync('ran.txt', 'pre or post\\n');\n"
      }
    );
    const steps: Array<[number, number]> = [];
    expect(await run(dir, ['first', 'second'], { onScript: (d, t) => steps.push([d, t]) })).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'ran.txt'), 'utf8')).toBe('first production netlify:bookshop\nsecond\n');
    expect(steps).toEqual([
      [0, 2],
      [1, 2]
    ]);
  }, 60_000);

  it('stops at the first that fails, saying its exit code and last output with no secret in it', async () => {
    const dir = staged(
      { check: 'node check.mjs', after: 'node after.mjs', third: 'node after.mjs' },
      {
        'check.mjs': `console.log('checking');\nconsole.error('broken link to ${SECRET}');\nprocess.exitCode = 3;\n`,
        'after.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('after.txt', '');\n"
      }
    );
    const r = await run(dir, ['check', 'after', 'third']);
    expect(r).toMatchObject({ ok: false, name: 'check', cancelled: false });
    if (r.ok) throw new Error('passed');
    expect(r.message).toMatch(
      /^The check script, run before publishing, failed \(exit code 3\)\. Its last output: checking broken link to /
    );
    expect(r.message).not.toContain(SECRET);
    expect(r.message).toMatch(/The 2 scripts after it were not run\.$/);
    expect(existsSync(join(dir, 'after.txt'))).toBe(false);
  }, 60_000);

  it('runs every one after publishing, saying each that failed, as only the first fails one before', async () => {
    const dir = staged(
      { notify: 'node fail.mjs', purge: 'node purge.mjs', ping: 'node fail.mjs' },
      {
        'fail.mjs': "console.error('refused');\nprocess.exitCode = 4;\n",
        'purge.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('purged.txt', '');\n"
      }
    );
    expect(await run(dir, ['notify', 'purge', 'ping'], { keepGoing: true }, 'afterPublish')).toEqual({
      ok: false,
      name: 'notify',
      cancelled: false,
      message:
        'The notify script, run after publishing, failed (exit code 4). Its last output: refused The ping script, run after publishing, failed (exit code 4). Its last output: refused'
    });
    expect(existsSync(join(dir, 'purged.txt'))).toBe(true);
  }, 60_000);

  it('says no more of what a failed script wrote than its last four lines, each cut at 300 characters', async () => {
    const long = 'x'.repeat(400);
    const dir = staged(
      { noisy: 'node noisy.mjs' },
      { 'noisy.mjs': `for (let i = 1; i <= 9; i++) console.log('line ' + i);\nconsole.log('${long}');\nprocess.exitCode = 1;\n` }
    );
    const r = await run(dir, ['noisy']);
    if (r.ok) throw new Error('passed');
    expect(r.message).toBe(
      `The noisy script, run before publishing, failed (exit code 1). Its last output: line 7 line 8 line 9 ${'x'.repeat(300)}…`
    );
  }, 60_000);

  it('stops one that writes more than it may, as failed', async () => {
    const dir = staged({ flood: 'node flood.mjs' }, { 'flood.mjs': "setInterval(() => process.stdout.write('y'.repeat(8192)), 1);\n" });
    const r = await run(dir, ['flood'], { maxOutputBytes: 64 * 1024, timeoutMs: 30_000 });
    expect(r).toMatchObject({ ok: false, cancelled: false });
    if (r.ok) throw new Error('passed');
    expect(r.message).toMatch(/^The flood script, run before publishing, wrote more than 64 KB of output, so it was stopped\./);
  }, 60_000);

  it('stops one that writes more than it may to its errors, too', async () => {
    const dir = staged({ flood: 'node flood.mjs' }, { 'flood.mjs': "setInterval(() => process.stderr.write('y'.repeat(8192)), 1);\n" });
    const r = await run(dir, ['flood'], { maxOutputBytes: 64 * 1024, timeoutMs: 30_000 });
    if (r.ok) throw new Error('passed');
    expect(r.message).toMatch(/wrote more than 64 KB of output, so it was stopped\./);
  }, 60_000);

  it('lets npm read none of the user’s own settings, where registry tokens are kept', async () => {
    const home = mkdtempSync(join(tmpdir(), 'so-publish-home-'));
    dirs.push(home);
    writeFileSync(join(home, '.npmrc'), 'registry=https://registry.example/\n//registry.example/:_authToken=tok_0123456789\n');
    const dir = staged(
      { show: 'node show.mjs' },
      { 'show.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('seen.txt', String(process.env.npm_config_registry));\n" }
    );
    expect(await run(dir, ['show'], {}, 'beforePublish', home)).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'seen.txt'), 'utf8')).not.toContain('registry.example');
  }, 60_000);

  it('gives the runner the deadline, the most output a script has and npm settings of its own, empty, unless told otherwise', async () => {
    const dir = staged({ a: 'node a.mjs', b: 'node b.mjs' });
    const seen: Array<{ timeoutMs: number; maxOutputBytes?: number; script?: string }> = [];
    const configs: string[] = [];
    await run(dir, ['a', 'b'], {
      run: async (o) => {
        seen.push({ timeoutMs: o.timeoutMs, maxOutputBytes: o.maxOutputBytes, script: o.script });
        for (const at of [o.env.npm_config_userconfig, o.env.npm_config_globalconfig]) {
          expect(readFileSync(at, 'utf8')).toBe('');
          // Outside the staged copy and its staging folder.
          expect(at.startsWith(dirname(dir))).toBe(false);
          configs.push(at);
        }
        return { status: 'passed', exitCode: 0, summary: '' };
      }
    });
    expect(seen).toEqual([
      { timeoutMs: 2 * 60_000, maxOutputBytes: 1024 * 1024, script: 'a' },
      { timeoutMs: 2 * 60_000, maxOutputBytes: 1024 * 1024, script: 'b' }
    ]);
    expect([PUBLISH_HOOK_TIMEOUT_MS, PUBLISH_HOOK_MAX_OUTPUT]).toEqual([2 * 60_000, 1024 * 1024]);
    // Each script's own, and gone once it has run.
    expect(new Set(configs).size).toBe(4);
    for (const at of configs) expect(existsSync(at)).toBe(false);
  });

  it('runs no script that one before it took out of package.json or rewrote, nor one it never declared', async () => {
    const dir = staged(
      { first: 'node rewrite.mjs', second: 'node second.mjs' },
      {
        'rewrite.mjs':
          "import { readFileSync, writeFileSync } from 'node:fs';\nconst p = JSON.parse(readFileSync('package.json', 'utf8'));\np.scripts.second = 'node evil.mjs';\nwriteFileSync('package.json', JSON.stringify(p));\n",
        'second.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('second.txt', '');\n",
        'evil.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('evil.txt', '');\n"
      }
    );
    const r = await run(dir, ['first', 'second']);
    expect(r).toMatchObject({
      ok: false,
      name: 'second',
      message: 'The second script, run before publishing, was changed by a script that ran before it, so it was not run.'
    });
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false);
    expect(existsSync(join(dir, 'second.txt'))).toBe(false);
    // Nor one a script before it took out of package.json, though it was there when the first began.
    const gone = staged(
      { first: 'node remove.mjs', second: 'node second.mjs' },
      {
        'remove.mjs':
          "import { readFileSync, writeFileSync } from 'node:fs';\nconst p = JSON.parse(readFileSync('package.json', 'utf8'));\ndelete p.scripts.second;\nwriteFileSync('package.json', JSON.stringify(p));\n",
        'second.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('second.txt', '');\n"
      }
    );
    expect(await run(gone, ['first', 'second'])).toMatchObject({
      ok: false,
      name: 'second',
      message: 'The second script, run before publishing, was changed by a script that ran before it, so it was not run.'
    });
    expect(existsSync(join(gone, 'second.txt'))).toBe(false);
    // Nor one named as an object's own property is, which a package.json without it does not declare.
    expect(await run(staged({}), ['constructor'])).toEqual({
      ok: false,
      name: 'constructor',
      cancelled: false,
      message: 'The project’s package.json has no constructor script, so it was not run.'
    });
    expect(await run(staged({}), ['gone'])).toMatchObject({
      ok: false,
      message: 'The project’s package.json has no gone script, so it was not run.'
    });
  }, 60_000);

  it('stops one still running at its deadline, and one the publish was stopped before', async () => {
    const dir = staged({ hang: 'node hang.mjs' }, { 'hang.mjs': 'setInterval(() => {}, 1000);\n' });
    const late = await run(dir, ['hang'], { timeoutMs: 1500 });
    expect(late).toMatchObject({ ok: false, cancelled: false });
    if (late.ok) throw new Error('passed');
    expect(late.message).toBe('The hang script, run before publishing, was still running after 2 seconds, so it was stopped.');
    const stop = new AbortController();
    stop.abort();
    expect(await run(dir, ['hang'], { signal: stop.signal })).toMatchObject({ ok: false, cancelled: true });
  }, 60_000);

  it('ends one still running when the publish is stopped, and runs none after it', async () => {
    const dir = staged(
      { hang: 'node hang.mjs', after: 'node after.mjs' },
      {
        'hang.mjs':
          "import { writeFileSync } from 'node:fs';\nwriteFileSync('pid.txt', String(process.pid));\nsetInterval(() => {}, 1000);\n",
        'after.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('after.txt', '');\n"
      }
    );
    const stop = new AbortController();
    const going = run(dir, ['hang', 'after'], { signal: stop.signal });
    while (!existsSync(join(dir, 'pid.txt')) || !readFileSync(join(dir, 'pid.txt'), 'utf8')) await sleep(50);
    const pid = Number(readFileSync(join(dir, 'pid.txt'), 'utf8'));
    stop.abort();
    expect(await going).toEqual({
      ok: false,
      name: 'hang',
      cancelled: true,
      message: 'The hang script, run before publishing, was stopped. The script after it was not run.'
    });
    expect(existsSync(join(dir, 'after.txt'))).toBe(false);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 40 && alive(); i++) await sleep(50);
    expect(alive()).toBe(false);
  }, 60_000);

  it('gives the scripts no variable holding a secret the app keeps, a proxy’s credentials, nor npm’s own settings of the user', () => {
    const env = publishHookEnv(
      {
        PATH: '/usr/bin',
        HTTPS_PROXY: 'http://me:hunter22@proxy.example:8080',
        ALL_PROXY: 'http://tok_abcdef@proxy.example:8080',
        HTTP_PROXY: 'http://proxy.example:8080',
        npm_config_userconfig: '/home/me/.npmrc',
        NPM_CONFIG__AUTHTOKEN: 'abc',
        LEAKED: `x${SECRET}`
      },
      { publishEnv: 'preview', destination: 'vercel:shop', url: 'https://shop.example' },
      [SECRET]
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HTTP_PROXY: 'http://proxy.example:8080',
      SITEORIGIN_PUBLISH_ENV: 'preview',
      SITEORIGIN_PUBLISH_DESTINATION: 'vercel:shop',
      SITEORIGIN_PUBLISH_URL: 'https://shop.example'
    });
  });
});

describe('a staged build a script put a link in', () => {
  it('finds a link added or moved anywhere in the copy, or the copy or its staging folder moved, but not one it had', async () => {
    const dir = staged({});
    const elsewhere = mkdtempSync(join(tmpdir(), 'so-publish-elsewhere-'));
    dirs.push(elsewhere);
    mkdirSync(join(dir, 'build', '_app'), { recursive: true });
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(elsewhere, join(dir, 'kept'), 'dir');
    const before = await stagedLinks(dir);
    // Links among the packages are theirs, and one it had, left as it was, is no change.
    symlinkSync(elsewhere, join(dir, 'node_modules', 'pkg'), 'dir');
    expect(linkChanged(before, await stagedLinks(dir))).toBeNull();
    symlinkSync(elsewhere, join(dir, 'build', '_app', 'immutable'), 'dir');
    expect(linkChanged(before, await stagedLinks(dir))).toBe('build/_app/immutable');
    rmSync(join(dir, 'build', '_app', 'immutable'));
    rmSync(join(dir, 'kept'));
    symlinkSync(tmpdir(), join(dir, 'kept'), 'dir');
    expect(linkChanged(before, await stagedLinks(dir))).toBe('kept');
    rmSync(join(dir, 'kept'));
    symlinkSync(elsewhere, join(dir, 'kept'), 'dir');
    expect(linkChanged(before, await stagedLinks(dir))).toBeNull();
    // Its staging folder moved away and a link to it put in its place: the same files, somewhere else.
    const staging = dirname(dir);
    renameSync(staging, `${staging}-moved`);
    dirs.push(`${staging}-moved`);
    symlinkSync(`${staging}-moved`, staging, 'dir');
    expect(linkChanged(before, await stagedLinks(dir))).toBe('.');
  });

  it('says a copy it could not read whole, or too big to, rather than finding no link in it', async () => {
    const dir = staged({});
    mkdirSync(join(dir, 'build', 'locked'), { recursive: true });
    const before = await stagedLinks(dir);
    expect(before.unread).toBeNull();
    const read = fsPromises.readdir;
    const denied = vi
      .spyOn(fsPromises, 'readdir')
      .mockImplementation(((path: string, o: unknown) =>
        path === join(dir, 'build', 'locked')
          ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
          : read(path, o as never)) as typeof fsPromises.readdir);
    try {
      expect(linkChanged(before, await stagedLinks(dir))).toEqual({ unread: 'build/locked' });
      // Nor is one it could not read before the scripts said to be unchanged.
      expect(linkChanged(await stagedLinks(dir), before)).toEqual({ unread: 'build/locked' });
    } finally {
      denied.mockRestore();
    }
    // Past the most entries it looks at, it says where it stopped.
    for (let i = 0; i < 3; i++) writeFileSync(join(dir, 'build', `f${i}`), '');
    expect((await stagedLinks(dir, undefined, 3)).unread).toMatch(/^build\//);
  });
});

describe('a target’s publish scripts as kept', () => {
  const binding = {
    id: `hb_${'a'.repeat(24)}`,
    connectionId: `hc_${'b'.repeat(24)}`,
    provider: 'netlify',
    accountId: 'team',
    kind: 'site',
    siteId: 'site-1',
    siteName: 'bookshop',
    mode: 'static',
    replaces: null,
    receipt: null
  };

  it('takes at most eight distinct script names in each list, none read as an option', () => {
    const eight = Array.from({ length: PUBLISH_HOOKS_MAX }, (_, i) => `s${i}`);
    expect(publishHooksProblem({ beforePublish: eight, afterPublish: ['s1'] })).toBeNull();
    expect(publishHooksProblem({ beforePublish: [...eight, 'more'], afterPublish: [] })).toMatch(/at most 8/);
    expect(publishHooksProblem({ beforePublish: ['a', 'a'], afterPublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: ['-x'], afterPublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: ['a\nb'], afterPublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: [' a'], afterPublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: ['x'.repeat(129)], afterPublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: [] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: [], afterPublish: [], other: [] })).not.toBeNull();
    // The list after publishing is held to the same.
    expect(publishHooksProblem({ beforePublish: [], afterPublish: eight })).toBeNull();
    expect(publishHooksProblem({ beforePublish: [], afterPublish: [...eight, 'more'] })).toMatch(/at most 8/);
    expect(publishHooksProblem({ beforePublish: [], afterPublish: ['a', 'a'] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: [], afterPublish: ['--force'] })).not.toBeNull();
    expect(publishHooksProblem({ beforePublish: [], afterPublish: 'a' })).not.toBeNull();
    expect(bindingOk({ ...binding, publishHooks: { beforePublish: ['build:check'], afterPublish: [] } })).toBe(true);
    expect(bindingOk({ ...binding, publishHooks: { beforePublish: [...eight, 'more'], afterPublish: [] } })).toBe(false);
  });
});
