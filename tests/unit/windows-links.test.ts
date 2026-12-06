/**
 * A build's links on Windows without the symbolic-link privilege (runtime/windows-links.ts): a refused link to a folder
 * becomes a junction, which Vercel's link handling still reads as a link, and a refused link to a file becomes a copy.
 * Junctions are Windows' own, so here a `real` file system refuses every link that is not one (as Windows does without
 * Developer Mode) and makes a junction as an ordinary link to the same absolute path, which is how it reads back.
 */
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { locateServerBuild } from '../../src/main/hosting/server-build';
import { allowLinksWithoutPrivilege, linkWithoutPrivilege } from '../../src/runtime/windows-links';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-win-links-')));
  dirs.push(d);
  return d;
};
const write = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const eperm = () => Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });

/** Windows without Developer Mode: only junctions. Records what was asked for. */
function unprivileged() {
  const calls: Array<{ target: string; type: string | null | undefined }> = [];
  const real = {
    symlinkSync: (target: fs.PathLike, path: fs.PathLike, type?: fs.symlink.Type | null) => {
      calls.push({ target: String(target), type });
      if (type !== 'junction') throw eperm();
      // A real junction on Windows, which needs no privilege; elsewhere Node ignores the type.
      fs.symlinkSync(target, path, 'junction');
    },
    statSync: fs.statSync,
    copyFileSync: fs.copyFileSync
  } as unknown as Parameters<typeof linkWithoutPrivilege>[3];
  return { real, calls };
}

describe('links without the symbolic-link privilege', () => {
  it('makes a refused link to a folder a junction to where it led, and one to a file a copy', () => {
    const root = temp();
    write(root, 'functions/![-]/catchall.func/index.js', 'fn');
    write(root, 'traced/file.js', 'traced');
    const { real, calls } = unprivileged();
    mkdirSync(join(root, 'functions/api'), { recursive: true });
    linkWithoutPrivilege('../![-]/catchall.func', join(root, 'functions/api/hello.func'), undefined, real);
    expect(calls.map((c) => c.type)).toEqual([undefined, 'junction']);
    const link = join(root, 'functions/api/hello.func');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(isAbsolute(readlinkSync(link))).toBe(true);
    expect(readFileSync(join(link, 'index.js'), 'utf8')).toBe('fn');

    linkWithoutPrivilege('traced/file.js', join(root, 'copy.js'), 'file', real);
    expect(lstatSync(join(root, 'copy.js')).isFile()).toBe(true);
    expect(readFileSync(join(root, 'copy.js'), 'utf8')).toBe('traced');

    // Paths given as file URLs, as fs takes them.
    linkWithoutPrivilege(pathToFileURL(join(root, 'traced/file.js')), pathToFileURL(join(root, 'from-url.js')), undefined, real);
    expect(readFileSync(join(root, 'from-url.js'), 'utf8')).toBe('traced');
  });

  it('still fails on a link to nothing, and on a refusal that is not about privilege', () => {
    const root = temp();
    const { real } = unprivileged();
    expect(() => linkWithoutPrivilege('missing.func', join(root, 'a.func'), undefined, real)).toThrow(/EPERM/);
    expect(existsSync(join(root, 'a.func'))).toBe(false);
    const busy = {
      ...real,
      symlinkSync: () => {
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      }
    } as typeof real;
    write(root, 'there/x', 'x');
    expect(() => linkWithoutPrivilege('there', join(root, 'b'), undefined, busy)).toThrow(/EEXIST/);
  });

  it('on Windows, makes this process’s links fall back, once', () => {
    const before = fs.symlinkSync;
    try {
      allowLinksWithoutPrivilege('win32');
      const patched = fs.symlinkSync;
      expect(patched).not.toBe(before);
      expect((patched as { withoutPrivilege?: true }).withoutPrivilege).toBe(true);
      allowLinksWithoutPrivilege('win32');
      expect(fs.symlinkSync).toBe(patched);
      // Still a link where links are allowed.
      const root = temp();
      write(root, 'there/x', 'x');
      fs.symlinkSync('there', join(root, 'here'), 'dir');
      expect(readFileSync(join(root, 'here', 'x'), 'utf8')).toBe('x');
    } finally {
      fs.symlinkSync = before;
    }
  });

  it('leaves every other platform’s links alone', () => {
    const before = fs.symlinkSync;
    allowLinksWithoutPrivilege('darwin');
    allowLinksWithoutPrivilege('linux');
    expect(fs.symlinkSync).toBe(before);
  });

  it('gives Vercel’s route links as junctions the same publishable output as links', async () => {
    const project = temp();
    const out = join(project, '.vercel/output');
    write(out, 'static/index.html', '<!doctype html>');
    write(out, 'functions/![-]/catchall.func/index.js', "export default 'fn';\n");
    write(out, 'functions/![-]/catchall.func/.vc-config.json', JSON.stringify({ handler: 'index.js', launcherType: 'Nodejs' }));
    const { real } = unprivileged();
    // As adapter-vercel makes them: relative, from the route's folder back to functions/.
    linkWithoutPrivilege('![-]/catchall.func', join(out, 'functions/index.func'), undefined, real);
    mkdirSync(join(out, 'functions/api'), { recursive: true });
    linkWithoutPrivilege('../![-]/catchall.func', join(out, 'functions/api/hello.func'), undefined, real);
    write(
      out,
      'config.json',
      JSON.stringify({
        version: 3,
        routes: [{ handle: 'filesystem' }, { src: '^/?$', dest: '/' }, { src: '^/api/hello/?$', dest: '/api/hello' }]
      })
    );
    const located = await locateServerBuild(project, 'vercel');
    expect(JSON.parse(readFileSync(join(out, 'config.json'), 'utf8')).routes.map((r: { dest?: string }) => r.dest)).toEqual([
      undefined,
      '/![-]/catchall',
      '/![-]/catchall'
    ]);
    expect(existsSync(join(out, 'functions/index.func'))).toBe(false);
    expect(existsSync(join(out, 'functions/api/hello.func'))).toBe(false);
    expect(located.build.server.entries).toEqual(['![-]/catchall.func/index.js']);
  });
});
