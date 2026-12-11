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
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { SCHEMA_VERSION } = await import('@shared/types');
const { createStarterState } = await import('@catalogue/starters');
const { copyProjectSource } = await import('../../src/main/export');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { readProject } = await import('../../src/main/project/documents');
const { BackupStore, backupKey, backupName, changedDuringCopy, folderProblem, pruneBackups, writeBackup } =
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
    for (const [i, text] of ['{}', '{"generator":"x","files":[]}', '{"generator":"x","files":"x"}', '[]'].entries()) {
      writeFileSync(join(project, 'siteorigin', 'generated-manifest.json'), text);
      await expect(writeBackup({ folder, name: `x${i}.zip`, scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
        /generated-manifest\.json is damaged/
      );
    }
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

  it('is not kept when the generated files’ manifest isn’t one, though it parses', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    for (const [i, text] of ['{}', '{"generator":"x","files":[]}', '{"generator":"x","files":"x"}', '[]'].entries()) {
      writeFileSync(join(project, 'siteorigin', 'generated-manifest.json'), text);
      await expect(writeBackup({ folder, name: `x${i}.zip`, scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
        /generated-manifest\.json is damaged/
      );
    }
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
    return { folder, name, size: statSync(join(folder, name)).size, sha256: digest(join(folder, name)), at };
  };

  it('removes the oldest of this app’s backups in the folder, and nothing else', async () => {
    const folder = temp('folder');
    const other = temp('other');
    // Recorded in any order.
    const files = [put(folder, 'b3.zip', 3), put(folder, 'b1.zip', 1), put(folder, 'b4.zip', 4), put(folder, 'b2.zip', 2)];
    const elsewhere = put(other, 'b0.zip', 0);
    writeFileSync(join(folder, 'someone-elses.zip'), 'keep me');
    const r = await pruneBackups(folder, [...files, elsewhere], 2);
    expect(r.problem).toBeNull();
    // Those in another folder stay recorded, and there.
    expect(r.files.map((f) => f.name)).toEqual(['b0.zip', 'b3.zip', 'b4.zip']);
    expect(readdirSync(folder).sort()).toEqual(['b3.zip', 'b4.zip', 'someone-elses.zip']);
    expect(readdirSync(other)).toEqual(['b0.zip']);
  });

  it('forgets a backup replaced or removed since, without removing it, whatever its size', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'b1.zip', 1, 'aaaa'), put(folder, 'b2.zip', 2), put(folder, 'b3.zip', 3), put(folder, 'b4.zip', 4)];
    // b1 was replaced by another file of the same size; b2 by one of another size; b3 was deleted.
    writeFileSync(join(folder, 'b1.zip'), 'bbbb');
    writeFileSync(join(folder, 'b2.zip'), 'something else entirely');
    rmSync(join(folder, 'b3.zip'));
    const r = await pruneBackups(folder, files, 0);
    expect(r.files).toEqual([]);
    expect(readdirSync(folder).sort()).toEqual(['b1.zip', 'b2.zip']);
    expect(readFileSync(join(folder, 'b1.zip'), 'utf8')).toBe('bbbb');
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
      files: [{ folder: '/Volumes/Backup', name: 'a.zip', size: 1, sha256: 'ab', at: 1 }]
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
      { ...record, files: [{ ...record.files[0], sha256: undefined }] }
    ]) {
      writeFileSync(file, JSON.stringify({ projects: { [key]: bad } }));
      expect(await new BackupStore(() => file).get(key)).toBeNull();
    }
  });
});

describe('a copy the project changed during', () => {
  const { changedDuringCopy } = await_import();
  function await_import() {
    return {
      changedDuringCopy: (...a: Parameters<typeof import('../../src/main/project/backup-archive').changedDuringCopy>) =>
        mod().then((m) => m.changedDuringCopy(...a))
    };
  }
  const mod = () => import('../../src/main/project/backup-archive');

  it('is told by any file or folder of the copy written, removed or added to since it began', async () => {
    const source = temp('source');
    mkdirSync(join(source, 'siteorigin', 'pages'), { recursive: true });
    writeFileSync(join(source, 'siteorigin', 'site.json'), '{}');
    writeFileSync(join(source, 'siteorigin', 'pages', 'home.json'), '{}');
    const copy = temp('copy');
    copyProjectTree(source, copy);
    const before = Date.now() - 60_000;
    const since = Date.now() + 60_000;
    // Nothing written since the copy began.
    expect(await changedDuringCopy(source, copy, since)).toBe(false);
    // Written since (any time after the copy began).
    expect(await changedDuringCopy(source, copy, before)).toBe(true);
    // Removed since.
    rmSync(join(source, 'siteorigin', 'pages', 'home.json'));
    expect(await changedDuringCopy(source, copy, since)).toBe(true);
  });
});

function copyProjectTree(from: string, to: string) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) {
      mkdirSync(join(to, e.name));
      copyProjectTree(join(from, e.name), join(to, e.name));
    } else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)));
  }
}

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
