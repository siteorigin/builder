/**
 * Automatic backups' ZIP files (#5514): each opens as File › Open Project opens one, holds the editable project with its
 * private brief and drafts but not its history or private files, never goes to a folder that isn't there, and only this
 * app's own backups, unchanged since, are ever removed to keep the number set.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_KEEP_MAX } from '@shared/backup';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { SCHEMA_VERSION } = await import('@shared/types');
const { createStarterState } = await import('@catalogue/starters');
const { copyProjectSource } = await import('../../src/main/export');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { readProject } = await import('../../src/main/project/documents');
const { BackupStore, asWritten, backupKey, backupName, changedDuringCopy, clearStaging, folderProblem, pruneBackups, writeBackup } =
  await import('../../src/main/project/backup-archive');

const dirs: string[] = [];
const temp = (name = 'x') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-backup-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function makeProject(): Promise<string> {
  const dir = join(temp('project'), 'storefront');
  mkdirSync(dir);
  const state = createStarterState('blank', 'Storefront', false);
  const s = await ProjectSession.create(dir, state);
  await s.close();
  writeFileSync(
    join(dir, 'siteorigin', 'brief.json'),
    JSON.stringify({ schemaVersion: SCHEMA_VERSION, description: 'The shop', notes: 'Client: Ana' })
  );
  writeFileSync(join(dir, '.env'), 'SECRET=1\n');
  // What an editor leaves of private files.
  writeFileSync(join(dir, '.env~'), 'SECRET=1\n');
  mkdirSync(join(dir, 'keys'), { recursive: true });
  writeFileSync(join(dir, 'keys', 'client.pem~'), 'KEY');
  writeFileSync(join(dir, 'keys', '#.npmrc#'), 'TOKEN');
  writeFileSync(join(dir, '..env.swp'), 'SECRET=1\n');
  writeFileSync(join(dir, 'keys', '.client.pem.swo'), 'KEY');
  writeFileSync(join(dir, 'keys', '.client.pem.swn'), 'KEY');
  writeFileSync(join(dir, '.npmrc.~1~'), 'TOKEN');
  writeFileSync(join(dir, '.env (Ana’s conflicted copy 2026-12-11)'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc 2'), 'TOKEN');
  writeFileSync(join(dir, '.sync-conflict-20261211-103005-ABCDEFG.env'), 'SECRET=1\n');
  writeFileSync(join(dir, 'keys', 'deploy.sync-conflict-20261211-103005-ABCDEFG.key'), 'KEY');
  writeFileSync(join(dir, 'api-keys.sync-conflict-20261211-103005-ABCDEFG.json'), '{}');
  // A signed-in browser's cookies, in a folder duplicated in Finder.
  mkdirSync(join(dir, 'playwright', '.auth copy'), { recursive: true });
  writeFileSync(join(dir, 'playwright', '.auth copy', 'user.json'), '{"cookies":[]}');
  // A registry setup template the project keeps, named like none of them.
  writeFileSync(join(dir, '.npmrc.template'), '//registry.example.com/:_authToken=${TOKEN}');
  writeFileSync(join(dir, '.netrc.save.1'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc___jb_old___'), 'TOKEN');
  // A file of the site's own, named like none of them.
  mkdirSync(join(dir, 'src', 'lib'), { recursive: true });
  writeFileSync(join(dir, 'src', 'lib', '.environment.ts'), 'export {};');
  writeFileSync(join(dir, '.npmrc.~12~'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc.save'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc.save.1'), 'TOKEN');
  writeFileSync(join(dir, '..npmrc.un~'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc.kate-swp'), 'TOKEN');
  writeFileSync(join(dir, '.npmrc___jb_tmp___'), 'TOKEN');
  // A file of the site's own, only named like the app's credential files.
  mkdirSync(join(dir, 'src', 'lib', 'data'), { recursive: true });
  writeFileSync(join(dir, 'src', 'lib', 'data', 'example-api-keys.json'), '[]');
  mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'x', 'index.js'), '');
  // A vendored checkout with its own Git history and remotes.
  mkdirSync(join(dir, 'src', 'lib', 'vendored', '.git'), { recursive: true });
  writeFileSync(join(dir, 'src', 'lib', 'vendored', '.git', 'config'), '[remote "origin"]\n\turl = https://example.com/x.git\n');
  writeFileSync(join(dir, 'src', 'lib', 'vendored', 'index.js'), 'export {};\n');
  return dir;
}

const capture = (project: string) => (dest: string) => copyProjectSource(project, dest, { keepPrivate: true });
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

describe('a backup ZIP file', () => {
  it('opens as a project ZIP file does, with the brief and without history, tools, private files or other Git', async () => {
    const project = await makeProject();
    // The project's own history, which the backup leaves out.
    expect(existsSync(join(project, '.siteorigin'))).toBe(true);
    const folder = temp('folder');
    const name = backupName('Storefront', new Date(Date.UTC(2026, 11, 11, 10, 30, 5)), 'abc123');
    expect(name).toBe('storefront-backup-2026-12-11T10-30-05Z-abc123.zip');
    const file = await writeBackup({ folder, name, capture: capture(project), scratch: temp('scratch') });
    expect(file).toEqual({
      folder,
      name,
      size: statSync(join(folder, name)).size,
      mtime: statSync(join(folder, name)).mtimeMs,
      sha256: digest(join(folder, name)),
      at: expect.any(Number),
      synced: true
    });
    // Nothing else is left in the folder: no temporary file.
    expect(readdirSync(folder)).toEqual([name]);

    const read = await readProjectZip(join(folder, name));
    expect(read.kind).toBe('project');
    if (read.kind !== 'project') return;
    expect(read.name).toBe('Storefront');
    const paths = read.entries.map((e) => e.path.slice(read.root.length));
    expect(paths).toContain('siteorigin/brief.json');
    expect(paths).toContain('src/lib/vendored/index.js');
    expect(paths.some((p) => p.startsWith('.siteorigin/'))).toBe(false);
    expect(paths.some((p) => p.startsWith('node_modules/'))).toBe(false);
    expect(paths.some((p) => p.split('/').includes('.git'))).toBe(false);
    expect(paths).not.toContain('.env');
    for (const copy of [
      '.env~',
      'keys/client.pem~',
      'keys/#.npmrc#',
      '..env.swp',
      'keys/.client.pem.swo',
      'keys/.client.pem.swn',
      '.npmrc.~1~',
      '.npmrc.~12~',
      '.npmrc.save',
      '.npmrc.save.1',
      '..npmrc.un~',
      '.npmrc.kate-swp',
      '.npmrc___jb_tmp___',
      '.env (Ana’s conflicted copy 2026-12-11)',
      '.npmrc 2',
      '.sync-conflict-20261211-103005-ABCDEFG.env',
      'keys/deploy.sync-conflict-20261211-103005-ABCDEFG.key',
      'api-keys.sync-conflict-20261211-103005-ABCDEFG.json',
      '.netrc.save.1',
      '.npmrc___jb_old___'
    ])
      expect(paths).not.toContain(copy);
    expect(paths).toContain('src/lib/data/example-api-keys.json');
    expect(paths).toContain('src/lib/.environment.ts');
    expect(paths).toContain('.npmrc.template');
    expect(paths.some((p) => p.startsWith('playwright/.auth copy'))).toBe(false);

    // File › Open Project's own unpacking, then the project read from it.
    const opened = await unpackProject(join(folder, name), read, temp('restore'), 'storefront');
    const restored = await readProject(opened);
    expect(restored.state.site.name).toBe('Storefront');
    expect(JSON.parse(readFileSync(join(opened, 'siteorigin', 'brief.json'), 'utf8')).notes).toBe('Client: Ana');
  });

  it('is never written to a folder that isn’t there, and that folder is never made', async () => {
    const project = await makeProject();
    const gone = join(temp('drive'), 'Backups');
    expect(await folderProblem(gone)).toMatch(/can’t be found\. Connect the drive it is on, or choose another folder\.$/);
    const copy = vi.fn(capture(project));
    await expect(writeBackup({ folder: gone, name: 'a.zip', capture: copy, scratch: temp('scratch') })).rejects.toThrow(/can’t be found/);
    expect(copy).not.toHaveBeenCalled();
    expect(existsSync(gone)).toBe(false);
  });

  it('is not kept when its documents don’t read back as the project opens them, leaving the backups already there', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    writeFileSync(join(folder, 'storefront-backup-old.zip'), 'old');
    // The site's document is damaged, the manifest whole: the ZIP is a project ZIP file, but it wouldn't open.
    writeFileSync(join(project, 'siteorigin', 'site.json'), '{"schemaVersion": 1, "name": ');
    const scratch = temp('scratch');
    await expect(writeBackup({ folder, name: 'storefront-backup-new.zip', scratch, capture: capture(project) })).rejects.toThrow();
    expect(readdirSync(folder)).toEqual(['storefront-backup-old.zip']);
    // Its scratch copy is cleaned up.
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('is not kept when the generated files’ manifest is damaged, which opening reads', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    writeFileSync(join(project, 'siteorigin', 'generated-manifest.json'), '{not json');
    await expect(writeBackup({ folder, name: 'x.zip', scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
      /generated-manifest\.json is damaged/
    );
    expect(readdirSync(folder)).toEqual([]);
  });

  it('is not kept when the generated files’ manifest isn’t one, though it parses', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const damaged = [
      '{}',
      '{"generator":"x","files":[]}',
      '{"generator":"x","files":"x"}',
      '[]',
      // A generated file outside the project, which generating the website refuses, recorded or being written.
      '{"generator":"x","files":{"src/routes/+page.svelte":"abc","../outside.svelte":"abc"}}',
      '{"generator":"x","files":{"/etc/hosts":"abc"}}',
      '{"generator":"x","files":{},"pending":{"../outside.svelte":"abc"}}',
      '{"generator":"x","files":{},"pending":[]}'
    ];
    for (const [i, text] of damaged.entries()) {
      writeFileSync(join(project, 'siteorigin', 'generated-manifest.json'), text);
      await expect(writeBackup({ folder, name: `x${i}.zip`, scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
        /generated-manifest\.json is damaged/
      );
    }
    // Files a publication was writing, each in the project: kept.
    writeFileSync(
      join(project, 'siteorigin', 'generated-manifest.json'),
      '{"generator":"x","files":{"src/routes/+page.svelte":"abc"},"pending":{"src/routes/about/+page.svelte":"abc"}}'
    );
    await expect(writeBackup({ folder, name: 'p.zip', scratch: temp('scratch'), capture: capture(project) })).resolves.toMatchObject({
      name: 'p.zip'
    });
    // Empty, opening starts from none: kept.
    writeFileSync(join(project, 'siteorigin', 'generated-manifest.json'), '');
    await expect(writeBackup({ folder, name: 'y.zip', scratch: temp('scratch'), capture: capture(project) })).resolves.toMatchObject({
      name: 'y.zip'
    });
  });

  it('is not kept when its documents stop the project opening, though each reads', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    // The site names a home page there is no document for.
    const site = JSON.parse(readFileSync(join(project, 'siteorigin', 'site.json'), 'utf8'));
    site.homePageId = 'no-such-page';
    writeFileSync(join(project, 'siteorigin', 'site.json'), JSON.stringify(site));
    await expect(writeBackup({ folder, name: 'x.zip', scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
      /inconsistent, so the backup wouldn’t open/
    );
    expect(readdirSync(folder)).toEqual([]);
  });

  it('is not written once the folder is found unfit just before', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    await expect(
      writeBackup({
        folder,
        name: 'x.zip',
        scratch: temp('scratch'),
        capture: capture(project),
        beforeWrite: async () => {
          throw new Error('Choose a folder outside the project.');
        }
      })
    ).rejects.toThrow('Choose a folder outside the project.');
    expect(readdirSync(folder)).toEqual([]);
  });

  it('leaves nothing behind when the project has a read-only folder', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const scratch = temp('scratch');
    mkdirSync(join(project, 'vendor', 'lib'), { recursive: true });
    writeFileSync(join(project, 'vendor', 'lib', 'a.js'), 'export {}');
    chmodSync(join(project, 'vendor', 'lib'), 0o555);
    chmodSync(join(project, 'vendor'), 0o555);
    try {
      await expect(writeBackup({ folder, name: 'r.zip', scratch, capture: capture(project) })).resolves.toMatchObject({ name: 'r.zip' });
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      chmodSync(join(project, 'vendor'), 0o755);
      chmodSync(join(project, 'vendor', 'lib'), 0o755);
    }
  });

  it('makes no backup when a private file’s copy can’t be left out', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    // Something holding the staging copy's `.env~` (a scanner on Windows): it can't be removed.
    const real = fsp.rm.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'rm')
      .mockImplementation(((p: string, ...rest: unknown[]) =>
        basename(p) === '.env~'
          ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' }))
          : (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fsp.rm);
    try {
      await expect(writeBackup({ folder, name: 'p.zip', scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
        /\.env~ couldn’t be left out of the backup/
      );
      expect(readdirSync(folder)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves out another Git in a read-only folder of the project', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    // A submodule's checkout: its `.git` is a file pointing at the Git folder elsewhere.
    mkdirSync(join(project, 'vendored'), { recursive: true });
    writeFileSync(join(project, 'vendored', '.git'), 'gitdir: /Users/someone/secret-repo/.git/modules/vendored');
    writeFileSync(join(project, 'vendored', 'a.js'), 'export {}');
    // And a nested checkout's own Git folder.
    mkdirSync(join(project, 'vendored-too', '.git'), { recursive: true });
    writeFileSync(join(project, 'vendored-too', '.git', 'HEAD'), 'ref: refs/heads/main');
    writeFileSync(join(project, 'vendored-too', 'b.js'), 'export {}');
    chmodSync(join(project, 'vendored'), 0o555);
    chmodSync(join(project, 'vendored-too'), 0o555);
    try {
      await expect(writeBackup({ folder, name: 'v.zip', scratch: temp('scratch'), capture: capture(project) })).resolves.toMatchObject({
        name: 'v.zip'
      });
      // Not in the file at all, not only left out when it is read.
      const bytes = readFileSync(join(folder, 'v.zip'));
      expect(bytes.includes('vendored/.git')).toBe(false);
      expect(bytes.includes('vendored/a.js')).toBe(true);
      expect(bytes.includes('vendored-too/.git')).toBe(false);
      expect(bytes.includes('vendored-too/b.js')).toBe(true);
    } finally {
      chmodSync(join(project, 'vendored'), 0o755);
      chmodSync(join(project, 'vendored-too'), 0o755);
    }
  });

  it('clears what a backup of this project cut short a day ago left in the folder, and nothing else', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const old = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    const stale = '.storefront-backup-2026-01-01T00-00-00Z-abcdef.zip.0123abcd.partial';
    const fresh = '.storefront-backup-2026-01-02T00-00-00Z-abcdef.zip.4567abcd.partial';
    // Another project's, a name not quite one this app gives, and the author's own.
    const others = [
      '.blog-backup-2026-01-01T00-00-00Z-abcdef.zip.0123abcd.partial',
      '.storefront-2026-01-01T00-00-00Z-abcdef.zip.0123abcd.partial',
      '.notes.partial'
    ];
    for (const n of [stale, fresh, ...others]) writeFileSync(join(folder, n), 'x');
    for (const n of [stale, ...others]) utimesSync(join(folder, n), old, old);
    const name = 'storefront-backup-2026-02-01T00-00-00Z-123456.zip';
    await writeBackup({ folder, name, scratch: temp('scratch'), capture: capture(project) });
    expect(readdirSync(folder).sort()).toEqual([fresh, ...others, name].sort());
  });

  it('is not kept when what was copied is no project at all', async () => {
    const folder = temp('folder');
    await expect(
      writeBackup({
        folder,
        name: 'x.zip',
        scratch: temp('scratch'),
        capture: async (dest) => writeFileSync(join(dest, 'readme.txt'), 'hello')
      })
    ).rejects.toThrow(/didn’t read back as a project/);
    expect(readdirSync(folder)).toEqual([]);
  });

  it('is not kept when the copy fails, and the error says why', async () => {
    const folder = temp('folder');
    const scratch = temp('scratch');
    await expect(
      writeBackup({
        folder,
        name: 'x.zip',
        scratch,
        capture: async () => {
          throw new Error('A source’s settings changed outside the app.');
        }
      })
    ).rejects.toThrow('A source’s settings changed outside the app.');
    expect(readdirSync(folder)).toEqual([]);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('is called off by its signal before it reaches the folder', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const abort = new AbortController();
    await expect(
      writeBackup({
        folder,
        name: 'x.zip',
        scratch: temp('scratch'),
        signal: abort.signal,
        capture: async (dest) => {
          await capture(project)(dest);
          abort.abort();
        }
      })
    ).rejects.toThrow();
    expect(readdirSync(folder)).toEqual([]);
  });
});

describe('keeping the number of backups set', () => {
  const put = (folder: string, name: string, at: number, body = name) => {
    writeFileSync(join(folder, name), body);
    const st = statSync(join(folder, name));
    return { folder, name, size: st.size, mtime: st.mtimeMs, sha256: digest(join(folder, name)), at };
  };

  it('removes the oldest of this app’s backups in the folder, and nothing else', async () => {
    const folder = temp('folder');
    const other = temp('other');
    // Recorded in the order they were made.
    const elsewhere = put(other, 'b0.zip', 0);
    const files = [put(folder, 'b1.zip', 1), put(folder, 'b2.zip', 2), put(folder, 'b3.zip', 3), put(folder, 'b4.zip', 4)];
    writeFileSync(join(folder, 'someone-elses.zip'), 'keep me');
    const r = await pruneBackups(folder, [elsewhere, ...files], 2);
    expect(r.problem).toBeNull();
    // Those in another folder stay recorded, and there.
    expect(r.files.map((f) => f.name)).toEqual(['b0.zip', 'b3.zip', 'b4.zip']);
    expect(readdirSync(folder).sort()).toEqual(['b3.zip', 'b4.zip', 'someone-elses.zip']);
    expect(readdirSync(other)).toEqual(['b0.zip']);
  });

  it('forgets a backup replaced since without removing it, whatever its size, and keeps one removed on the list', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'b1.zip', 1, 'aaaa'), put(folder, 'b2.zip', 2), put(folder, 'b3.zip', 3), put(folder, 'b4.zip', 4)];
    // b1 was replaced by another file of the same size; b2 by one of another size; b3 was deleted.
    writeFileSync(join(folder, 'b1.zip'), 'bbbb');
    writeFileSync(join(folder, 'b2.zip'), 'something else entirely');
    rmSync(join(folder, 'b3.zip'));
    const r = await pruneBackups(folder, files, 0);
    // b3 may be on a drive that isn't plugged in: kept on the list, not counted.
    expect(r.files.map((f) => f.name)).toEqual(['b3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['b1.zip', 'b2.zip']);
    expect(readFileSync(join(folder, 'b1.zip'), 'utf8')).toBe('bbbb');
  });

  it('never keeps a backup changed in place since as one of the newest, in place of an older one as written', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'c1.zip', 1), put(folder, 'c2.zip', 2), put(folder, 'c3.zip', 3)];
    // c2 damaged in place since: the same size, a later time.
    writeFileSync(join(folder, 'c2.zip'), 'xx.zip');
    utimesSync(join(folder, 'c2.zip'), new Date(Date.now() + 86_400_000), new Date(Date.now() + 86_400_000));
    const r = await pruneBackups(folder, files, 2);
    // c1 and c3 are the two kept; c2 is forgotten and left where it is.
    expect(r.files.map((f) => f.name)).toEqual(['c1.zip', 'c3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['c1.zip', 'c2.zip', 'c3.zip']);
  });

  it('never keeps a backup damaged since in place of an older good one, though its size and time are the same', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'd1.zip', 1), put(folder, 'd2.zip', 2), put(folder, 'd3.zip', 3)];
    // d2's bytes damaged on the drive, its size and time as they were.
    const was = statSync(join(folder, 'd2.zip'));
    writeFileSync(join(folder, 'd2.zip'), 'dX.zip');
    utimesSync(join(folder, 'd2.zip'), was.atime, was.mtime);
    // And one older or later than written, past what a drive rounds a time to.
    const r = await pruneBackups(folder, files, 2);
    expect(r.files.map((f) => f.name)).toEqual(['d1.zip', 'd3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['d1.zip', 'd2.zip', 'd3.zip']);
    const older = [put(folder, 'e1.zip', 1), put(folder, 'e2.zip', 2), put(folder, 'e3.zip', 3)];
    utimesSync(join(folder, 'e2.zip'), new Date(2020, 0, 1), new Date(2020, 0, 1));
    expect((await pruneBackups(folder, older, 2)).files.map((f) => f.name)).toEqual(['e1.zip', 'e3.zip']);
  });

  it('takes the last recorded as the newest, whatever the clock or its name says', async () => {
    const folder = temp('folder');
    // The clock was put back between them: the newest backup has the earlier time, and a name that sorts first.
    const before = put(folder, 'f9.zip', 2000);
    const latest = put(folder, 'f1.zip', 1000);
    const r = await pruneBackups(folder, [before, latest], 1);
    expect(r.files.map((f) => f.name)).toEqual(['f1.zip']);
    expect(readdirSync(folder)).toEqual(['f1.zip']);
  });

  it('keeps the backups of a drive taken out, at the same path as another, and their number once it is back', async () => {
    const folder = temp('folder');
    const elsewhere = temp('drive-a');
    // Drive A, at the folder's path, holds two backups; then drive B is put there in its place.
    const onA = [put(folder, 'a1.zip', 1), put(folder, 'a2.zip', 2)];
    for (const f of onA) renameSync(join(folder, f.name), join(elsewhere, f.name));
    const onB = put(folder, 'b1.zip', 3);
    const r = await pruneBackups(folder, [...onA, onB], 1);
    expect(r.files.map((f) => f.name)).toEqual(['a1.zip', 'a2.zip', 'b1.zip']);
    expect(readdirSync(folder)).toEqual(['b1.zip']);
    // Drive A back, with a backup made on it: the oldest on it go, B's stays on the list.
    for (const f of onA) renameSync(join(elsewhere, f.name), join(folder, f.name));
    rmSync(join(folder, 'b1.zip'));
    const a3 = put(folder, 'a3.zip', 4);
    const again = await pruneBackups(folder, [...r.files, a3], 1);
    expect(again.files.map((f) => f.name)).toEqual(['b1.zip', 'a3.zip']);
    expect(readdirSync(folder)).toEqual(['a3.zip']);
  });

  it('keeps only so many backups not there on the list, the newest, so those removed by hand don’t add up', async () => {
    const folder = temp('folder');
    const gone = Array.from({ length: 4 * BACKUP_KEEP_MAX + 3 }, (_, i) => {
      const f = put(folder, `g${i}.zip`, i);
      rmSync(join(folder, f.name));
      return f;
    });
    const r = await pruneBackups(folder, gone, 1);
    expect(r.files).toEqual(gone.slice(3));
  });

  it('keeps a backup on the list that goes as it is read (a drive unplugged as it prunes)', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'v1.zip', 1), put(folder, 'v2.zip', 2), put(folder, 'v3.zip', 3)];
    const real = fsp.open.bind(fsp);
    const spy = vi.spyOn(fsp, 'open').mockImplementation(((p: string, ...rest: unknown[]) => {
      if (basename(p) !== 'v2.zip') return (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      return Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    }) as typeof fsp.open);
    try {
      const r = await pruneBackups(folder, files, 1);
      // v3 is the one kept; v2 couldn't be read, so stays listed; v1 is removed as one past the number.
      expect(r.files.map((f) => f.name)).toEqual(['v2.zip', 'v3.zip']);
      expect(readdirSync(folder).sort()).toEqual(['v2.zip', 'v3.zip']);
    } finally {
      spy.mockRestore();
    }
  });

  it('clears the staging copies a backup the app quit during left in its own folder, and nothing else', async () => {
    const scratch = temp('scratch');
    mkdirSync(join(scratch, 'siteorigin-backup-abc123', 'project'), { recursive: true });
    writeFileSync(join(scratch, 'siteorigin-backup-abc123', 'project', 'a.txt'), 'x');
    mkdirSync(join(scratch, 'something-else'));
    writeFileSync(join(scratch, 'siteorigin-backup-file'), 'x');
    await clearStaging(scratch);
    expect(readdirSync(scratch).sort()).toEqual(['siteorigin-backup-file', 'something-else']);
    // A folder that isn't there yet: nothing to do.
    await clearStaging(join(scratch, 'missing'));
  });

  it('keeps to a number of backups raised while it removes them', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'g1.zip', 1), put(folder, 'g2.zip', 2), put(folder, 'g3.zip', 3)];
    let asked = 0;
    // One at first; five once the author raised it, as the first is looked at.
    const r = await pruneBackups(folder, files, () => (asked++ === 0 ? 1 : 5));
    expect(r.files.map((f) => f.name)).toEqual(['g1.zip', 'g2.zip', 'g3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['g1.zip', 'g2.zip', 'g3.zip']);
  });

  it('keeps on the list a backup that couldn’t be looked at for a moment', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'h1.zip', 1), put(folder, 'h2.zip', 2), put(folder, 'h3.zip', 3)];
    const real = fsp.lstat.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'lstat')
      .mockImplementation(((p: string, ...rest: unknown[]) =>
        basename(p) === 'h1.zip' || basename(p) === 'h2.zip'
          ? Promise.reject(Object.assign(new Error('Not now'), { code: basename(p) === 'h1.zip' ? 'EIO' : 'EACCES' }))
          : (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fsp.lstat);
    try {
      const r = await pruneBackups(folder, files, 1);
      expect(r.files.map((f) => f.name)).toEqual(['h1.zip', 'h2.zip', 'h3.zip']);
      expect(readdirSync(folder).sort()).toEqual(['h1.zip', 'h2.zip', 'h3.zip']);
    } finally {
      spy.mockRestore();
    }
  });

  it('takes a backup as written within the two seconds a FAT drive rounds its time to, and not past them', () => {
    const f = { folder: '/f', name: 'a.zip', size: 3, mtime: 10_000, sha256: 'x', at: 1 };
    const st = (size: number, mtimeMs: number) => ({ isFile: () => true, size, mtimeMs });
    expect(asWritten(st(3, 10_000), f)).toBe(true);
    expect(asWritten(st(3, 8_000), f)).toBe(true);
    expect(asWritten(st(3, 12_000), f)).toBe(true);
    expect(asWritten(st(3, 12_001), f)).toBe(false);
    expect(asWritten(st(3, 7_999), f)).toBe(false);
    expect(asWritten(st(4, 10_000), f)).toBe(false);
    expect(asWritten({ isFile: () => false, size: 3, mtimeMs: 10_000 }, f)).toBe(false);
    expect(asWritten(null, f)).toBe(false);
  });

  it('stops removing once called off', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'b1.zip', 1), put(folder, 'b2.zip', 2), put(folder, 'b3.zip', 3)];
    const abort = new AbortController();
    abort.abort();
    const r = await pruneBackups(folder, files, 1, abort.signal);
    expect(r.files.map((f) => f.name)).toEqual(['b1.zip', 'b2.zip', 'b3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['b1.zip', 'b2.zip', 'b3.zip']);
  });

  it('never follows a name out of the folder', async () => {
    const outside = temp('outside');
    const folder = temp('folder');
    const victim = put(outside, 'victim.zip', 0);
    const r = await pruneBackups(folder, [{ ...victim, folder, name: `../${basename(outside)}/victim.zip` }], 0);
    expect(r.files).toEqual([]);
    expect(existsSync(join(outside, 'victim.zip'))).toBe(true);
  });

  it('says when an older backup can’t be removed, and keeps it on the list', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const inner = join(temp('folder'), 'locked');
    mkdirSync(inner);
    const files = [put(inner, 'b1.zip', 1), put(inner, 'b2.zip', 2)];
    chmodSync(inner, 0o555);
    try {
      const r = await pruneBackups(inner, files, 1);
      expect(r.problem).toMatch(/^An older backup couldn’t be removed from .*, so the folder holds more than 1\.$/);
      expect(r.files.map((f) => f.name)).toEqual(['b1.zip', 'b2.zip']);
    } finally {
      chmodSync(inner, 0o755);
    }
  });

  it('keeps each project’s record on this computer, by its ID and folder', async () => {
    const file = join(temp('userdata'), 'project-backups.json');
    const store = new BackupStore(() => file);
    const key = backupKey('p123', '/sites/storefront');
    expect(await store.get(key)).toBeNull();
    const record = {
      folder: '/Volumes/Backup',
      intervalHours: 24,
      keep: 7,
      lastAt: null,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: [{ folder: '/Volumes/Backup', name: 'a.zip', size: 1, mtime: 1, sha256: 'ab', at: 1 }]
    };
    await store.update(key, () => record);
    // A copy of the project elsewhere, or another project in the same folder, is another record.
    expect(await new BackupStore(() => file).get(backupKey('p123', '/elsewhere/storefront'))).toBeNull();
    expect(await new BackupStore(() => file).get(backupKey('p999', '/sites/storefront'))).toBeNull();
    expect(await new BackupStore(() => file).get(key)).toEqual(record);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // A change the author asked for that couldn't be written changes nothing, added or removed; what a backup records
    // is taken at once, so a backup that couldn't be recorded still paces the next.
    const broken = new BackupStore(() => join(file, 'not-a-folder', 'x.json'));
    await expect(broken.update(key, () => record, { asked: true })).rejects.toThrow();
    expect(await broken.get(key)).toBeNull();
    await expect(broken.update(key, () => record)).rejects.toThrow();
    expect(await broken.get(key)).toEqual(record);
    await expect(broken.update(key, () => null, { asked: true })).rejects.toThrow();
    expect(await broken.get(key)).toEqual(record);
    await store.update(key, () => null);
    expect(await new BackupStore(() => file).get(key)).toBeNull();
    // A record that can't be used is left out, not read: each field checked.
    for (const bad of [
      { ...record, folder: 3 },
      { ...record, pending: 'yes' },
      { ...record, files: [{ ...record.files[0], sha256: undefined }] },
      { ...record, files: [{ ...record.files[0], mtime: undefined }] },
      { ...record, files: [{ ...record.files[0], mtime: '1' }] }
    ]) {
      writeFileSync(file, JSON.stringify({ projects: { [key]: bad } }));
      expect(await new BackupStore(() => file).get(key)).toBeNull();
    }
  });
});

describe('the records of every project’s backups', () => {
  it('are never taken as none when their file couldn’t be read, so no change writes over the others', async () => {
    const dir = temp('store');
    const file = join(dir, 'project-backups.json');
    const record = (folder: string) => ({
      folder,
      intervalHours: 24,
      keep: 7,
      lastAt: null,
      failure: null,
      pruneProblem: null,
      pending: false,
      files: []
    });
    // Unreadable for now (a folder where the file is).
    mkdirSync(file);
    const store = new BackupStore(() => file);
    await expect(store.get('a')).rejects.toThrow();
    // Readable again, with another project's record in it.
    rmSync(file, { recursive: true });
    writeFileSync(file, JSON.stringify({ projects: { a: record('/Volumes/A') } }));
    await store.update('b', () => record('/Volumes/B'), { asked: true });
    expect(await new BackupStore(() => file).get('a')).toEqual(record('/Volumes/A'));
    expect(await new BackupStore(() => file).get('b')).toEqual(record('/Volumes/B'));
  });
});

describe('a copy the project changed during', () => {
  it('is told by any file or folder of the copy written, removed or added to since it began', async () => {
    const source = temp('source');
    mkdirSync(join(source, 'siteorigin', 'pages'), { recursive: true });
    writeFileSync(join(source, 'siteorigin', 'site.json'), '{}');
    writeFileSync(join(source, 'siteorigin', 'pages', 'home.json'), '{}');
    const copy = temp('copy');
    copyTree(source, copy);
    const later = Date.now() + 60_000;
    // Nothing written since the copy began.
    expect(await changedDuringCopy(source, copy, later)).toBe(false);
    // Written since.
    expect(await changedDuringCopy(source, copy, Date.now() - 60_000)).toBe(true);
    // A file added to a folder of it since (the folder's time moves; the copy has no such file to look at).
    const soon = Date.now() - 1;
    writeFileSync(join(source, 'siteorigin', 'pages', 'about.json'), '{}');
    const touched = await changedDuringCopy(source, copy, soon);
    expect(touched).toBe(true);
    // A file added since: inside a folder, that folder's time moves; at the top, the project folder's does.
    await new Promise((r) => setTimeout(r, 20));
    const began = Date.now();
    await new Promise((r) => setTimeout(r, 20));
    expect(await changedDuringCopy(source, copy, began)).toBe(false);
    // Only its status changed (a mode, a rename back): its change time moves, not its write time.
    chmodSync(join(source, 'siteorigin', 'site.json'), 0o600);
    expect(await changedDuringCopy(source, copy, began)).toBe(process.platform !== 'win32');
    writeFileSync(join(source, 'README.md'), 'new');
    expect(await changedDuringCopy(source, copy, began)).toBe(true);
    // Removed since.
    rmSync(join(source, 'siteorigin', 'pages', 'home.json'));
    expect(await changedDuringCopy(source, copy, later)).toBe(true);
  });
});

function copyTree(from: string, to: string) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) {
      mkdirSync(join(to, e.name));
      copyTree(join(from, e.name), join(to, e.name));
    } else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)));
  }
}
