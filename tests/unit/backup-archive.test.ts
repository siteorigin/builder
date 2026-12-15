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
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';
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
const {
  BackupStore,
  BackupRecordsUnreadable,
  asWritten,
  backupKey,
  backupName,
  changedDuringCopy,
  clearStaging,
  folderProblem,
  lastWith,
  markUnpacked,
  pruneBackups,
  writeBackup
} = await import('../../src/main/project/backup-archive');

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
  writeFileSync(join(dir, 'src', 'lib', '.npmrc (example).txt'), 'registry=https://registry.example.com/');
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

/** A whole 1×1 PNG, so a smaller copy of it is never judged damaged. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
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
      held: expect.arrayContaining(['siteorigin/site.json', 'siteorigin/brief.json']),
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
    expect(paths).toContain('src/lib/.npmrc (example).txt');
    expect(paths.some((p) => p.startsWith('playwright/.auth copy'))).toBe(false);

    expect(paths).toContain('.siteorigin-handover');

    // File › Open Project's own unpacking, then the project read from it.
    const opened = await unpackProject(join(folder, name), read, temp('restore'), 'storefront');
    const restored = await readProject(opened);
    expect(restored.state.site.name).toBe('Storefront');
    expect(JSON.parse(readFileSync(join(opened, 'siteorigin', 'brief.json'), 'utf8')).notes).toBe('Client: Ana');
  });

  it('counts the files the site uses that it was made without, which Project health reports missing (#6349)', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const scratch = temp('scratch');
    const assetsFile = join(project, 'siteorigin', 'assets.json');
    const siteFile = join(project, 'siteorigin', 'site.json');
    const assets = JSON.parse(readFileSync(assetsFile, 'utf8'));
    const image = (id: string, stem: string) => ({
      id,
      name: stem,
      kind: 'image',
      file: `static/assets/${stem}.png`,
      mime: 'image/png',
      bytes: 4,
      width: 960,
      height: 640,
      hash: '854c5a0c',
      variants: [480, 768].map((width) => ({ width, file: `static/assets/${stem}-${width}w.png` }))
    });
    // The site shows the kitchen picture, cropped from another; the yard one is only in the library.
    const source = {
      file: 'static/assets/kitchen-0f0f0f0f.png',
      mime: 'image/png',
      bytes: PNG.length,
      hash: '0f0f0f0f',
      width: 960,
      height: 640
    };
    assets.assets.kitchen = {
      ...image('kitchen', 'kitchen-854c5a0c'),
      edit: { rotate: 0, crop: { x: 0, y: 0, width: 480, height: 320 }, source }
    };
    assets.assets.yard = image('yard', 'yard-1a2b3c4d');
    writeFileSync(assetsFile, JSON.stringify(assets));
    const site = JSON.parse(readFileSync(siteFile, 'utf8'));
    writeFileSync(siteFile, JSON.stringify({ ...site, socialImage: 'kitchen' }));
    mkdirSync(join(project, 'static', 'assets'), { recursive: true });
    // Only one of the kitchen picture's smaller copies is there: its original and the other copy went missing, and
    // every file of the unused yard picture.
    writeFileSync(join(project, 'static', 'assets', 'kitchen-854c5a0c-480w.png'), PNG);
    // The picture it was cropped from is there but cut short.
    writeFileSync(join(project, source.file), PNG.subarray(0, 24));
    const lacking = await writeBackup({ folder, name: 'storefront-backup-a.zip', capture: capture(project), scratch });
    expect(lacking.lacking).toEqual(['static/assets/kitchen-854c5a0c-768w.png', 'static/assets/kitchen-854c5a0c.png']);
    // Only what it has is recorded as in it (#6530): the kitchen picture's one copy and the documents, never a file of the
    // unused yard picture, which is never counted.
    expect(lacking.held).toContain('static/assets/kitchen-854c5a0c-480w.png');
    expect(lacking.held).toEqual(expect.arrayContaining(['siteorigin/site.json', 'siteorigin/assets.json']));
    expect(lacking.held.filter((f) => f.startsWith('static/'))).toEqual(['static/assets/kitchen-854c5a0c-480w.png']);
    // Every file there, the unused picture's original too, but one of its copies cut short: nothing is said, and the
    // damaged copy is never recorded as in it, though the picture isn't used.
    for (const f of ['kitchen-854c5a0c.png', 'kitchen-854c5a0c-768w.png', 'yard-1a2b3c4d.png', 'yard-1a2b3c4d-768w.png'])
      writeFileSync(join(project, 'static', 'assets', f), PNG);
    // The picture it was cropped from whole: its file again in a version from before the crop.
    writeFileSync(join(project, source.file), PNG);
    writeFileSync(join(project, 'static', 'assets', 'yard-1a2b3c4d-480w.png'), PNG.subarray(0, 24));
    const whole = await writeBackup({ folder, name: 'storefront-backup-b.zip', capture: capture(project), scratch });
    expect(whole).not.toHaveProperty('lacking');
    expect(whole.held.filter((f) => f.startsWith('static/'))).toEqual(
      [
        'kitchen-0f0f0f0f.png',
        'kitchen-854c5a0c-480w.png',
        'kitchen-854c5a0c-768w.png',
        'kitchen-854c5a0c.png',
        'yard-1a2b3c4d-768w.png',
        'yard-1a2b3c4d.png'
      ].map((f) => `static/assets/${f}`)
    );
  });

  it('counts a used picture whose original is damaged or changed, so the last backup with the recorded one is kept (#6386)', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const scratch = temp('scratch');
    const file = 'static/assets/kitchen-854c5a0c.png';
    const assetsFile = join(project, 'siteorigin', 'assets.json');
    const siteFile = join(project, 'siteorigin', 'site.json');
    const assets = JSON.parse(readFileSync(assetsFile, 'utf8'));
    assets.assets.kitchen = {
      id: 'kitchen',
      name: 'Kitchen',
      kind: 'image',
      file,
      mime: 'image/png',
      bytes: PNG.length,
      width: 1,
      height: 1,
      hash: createHash('sha256').update(PNG).digest('hex')
    };
    writeFileSync(assetsFile, JSON.stringify(assets));
    writeFileSync(siteFile, JSON.stringify({ ...JSON.parse(readFileSync(siteFile, 'utf8')), socialImage: 'kitchen' }));
    mkdirSync(join(project, 'static', 'assets'), { recursive: true });
    writeFileSync(join(project, file), PNG);
    const whole = await writeBackup({ folder, name: 'storefront-backup-a.zip', capture: capture(project), scratch });
    expect(whole).not.toHaveProperty('lacking');
    // Emptied outside the app: the next backup carries it as it is, and Keep 1 still holds on to the whole one.
    writeFileSync(join(project, file), '');
    const emptied = await writeBackup({ folder, name: 'storefront-backup-b.zip', capture: capture(project), scratch });
    expect(emptied.lacking).toEqual([file]);
    expect(emptied.held).not.toContain(file);
    const pruned = await pruneBackups(folder, [whole, emptied], 1);
    expect(pruned.files.map((f) => f.name)).toEqual(['storefront-backup-a.zip', 'storefront-backup-b.zip']);
    expect(readdirSync(folder).sort()).toEqual(['storefront-backup-a.zip', 'storefront-backup-b.zip']);
    // Another picture in its place is not the recorded one either.
    writeFileSync(
      join(project, file),
      await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
        .png()
        .toBuffer()
    );
    const changed = await writeBackup({ folder, name: 'storefront-backup-c.zip', capture: capture(project), scratch });
    expect(changed.lacking).toEqual([file]);
    expect(changed.held).not.toContain(file);
    // Used by no document, only by its address in a page of the author's own code, it is used all the same.
    writeFileSync(siteFile, JSON.stringify({ ...JSON.parse(readFileSync(siteFile, 'utf8')), socialImage: undefined }));
    const unused = await writeBackup({ folder, name: 'storefront-backup-d.zip', capture: capture(project), scratch });
    expect(unused).not.toHaveProperty('lacking');
    mkdirSync(join(project, 'src', 'routes', 'visit'), { recursive: true });
    writeFileSync(join(project, 'src', 'routes', 'visit', '+page.svelte'), '<img src="/assets/kitchen-854c5a0c.png" alt="">');
    const named = await writeBackup({ folder, name: 'storefront-backup-e.zip', capture: capture(project), scratch });
    expect(named.lacking).toEqual([file]);
    expect((await pruneBackups(folder, [whole, named], 1)).files.map((f) => f.name)).toEqual([whole.name, named.name]);
  });

  it('counts a project code component whose file is gone, deleted outside the app (#6419)', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const scratch = temp('scratch');
    const source = 'src/lib/siteorigin/custom/OpeningHours.svelte';
    mkdirSync(join(project, 'siteorigin', 'components', 'cmp_hours'), { recursive: true });
    writeFileSync(
      join(project, 'siteorigin', 'components', 'cmp_hours', 'component.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        id: 'cmp_hours',
        componentId: 'custom.hours',
        contractVersion: 1,
        kind: 'code',
        owner: 'project',
        name: 'Opening hours',
        description: '',
        category: 'content',
        tags: [],
        properties: {},
        parts: {},
        sourcePath: source
      })
    );
    mkdirSync(join(project, 'src', 'lib', 'siteorigin', 'custom'), { recursive: true });
    writeFileSync(join(project, source), '<p>Open daily</p>\n');
    const whole = await writeBackup({ folder, name: 'storefront-backup-a.zip', capture: capture(project), scratch });
    expect(whole).not.toHaveProperty('lacking');
    expect(whole.held).toEqual(expect.arrayContaining([source, 'siteorigin/components/cmp_hours/component.json']));
    // Gone from the folder: the ZIP is without it, so the last backup that has it is kept when older ones are pruned.
    rmSync(join(project, source));
    const without = await writeBackup({ folder, name: 'storefront-backup-b.zip', capture: capture(project), scratch });
    expect(without.lacking).toEqual([source]);
    expect(without.held).not.toContain(source);
    // A folder in its place has no code either.
    mkdirSync(join(project, source));
    writeFileSync(join(project, source, 'note.txt'), 'not code');
    const folderInstead = await writeBackup({ folder, name: 'storefront-backup-c.zip', capture: capture(project), scratch });
    expect(folderInstead.lacking).toEqual([source]);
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

  // Its final file damaged or replaced just as it was named (#6477): no backup, so none older makes way for it.
  for (const [what, damage] of [
    ['emptied', (final: string) => writeFileSync(final, '')],
    ['cut short', (final: string) => writeFileSync(final, readFileSync(final).subarray(0, Math.floor(statSync(final).size / 2)))],
    ['replaced by an older backup', (final: string, earlier: string) => writeFileSync(final, readFileSync(earlier))],
    // Its size as it was, so only what it holds tells.
    [
      'changed in one byte',
      (final: string) =>
        writeFileSync(
          final,
          readFileSync(final).map((b, i) => (i === 100 ? b ^ 0xff : b))
        )
    ]
  ] as const)
    it(`is not kept when its file is ${what} as it is named`, async () => {
      const project = await makeProject();
      const folder = temp('folder');
      const scratch = temp('scratch');
      const earlier = await writeBackup({ folder, name: 'storefront-backup-a.zip', capture: capture(project), scratch });
      writeFileSync(join(project, 'siteorigin', 'notes.txt'), 'Confirmed line 798.');
      const real = fsp.rename.bind(fsp);
      const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        await real(from, to);
        if (String(to) === join(folder, 'storefront-backup-b.zip')) damage(String(to), join(folder, earlier.name));
      });
      try {
        await expect(writeBackup({ folder, name: 'storefront-backup-b.zip', capture: capture(project), scratch })).rejects.toThrow(
          /changed as it was saved, so it doesn’t count as a backup/
        );
      } finally {
        spy.mockRestore();
      }
      // The earlier backup is as it was. The changed file is left as it is (it may be another's by then), for nothing
      // records it: it is never counted, kept to the number, or removed.
      expect(readdirSync(folder).sort()).toEqual([earlier.name, 'storefront-backup-b.zip']);
      expect(digest(join(folder, earlier.name))).toBe(earlier.sha256);
    });

  it('is not kept when its file changes as it is read back', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const final = join(folder, 'x.zip');
    const real = fsp.lstat.bind(fsp);
    let looks = 0;
    // Read back whole as it was, then a byte added before it is looked at again.
    const spy = vi.spyOn(fsp, 'lstat').mockImplementation((async (p: string, ...rest: unknown[]) => {
      if (String(p) === final && existsSync(final) && ++looks === 2) writeFileSync(final, 'x', { flag: 'a' });
      return (real as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
    }) as typeof fsp.lstat);
    try {
      await expect(writeBackup({ folder, name: 'x.zip', scratch: temp('scratch'), capture: capture(project) })).rejects.toThrow(
        /changed as it was saved/
      );
    } finally {
      spy.mockRestore();
    }
    expect(looks).toBe(2);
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
    return { folder, name, size: st.size, mtime: st.mtimeMs, sha256: digest(join(folder, name)), at, held: [] as string[] };
  };
  /** `f` made with the files `held` and without the files `lacking`. */
  const made = (f: ReturnType<typeof put>, held: string[], lacking: string[] = []) => ({
    ...f,
    held,
    ...(lacking.length ? { lacking } : {})
  });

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
    // Replaced later than it was written.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(folder, 'b1.zip'), later, later);
    writeFileSync(join(folder, 'b2.zip'), 'something else entirely');
    rmSync(join(folder, 'b3.zip'));
    const r = await pruneBackups(folder, files, 1);
    // b3 may be on a drive that isn't plugged in: kept on the list, not counted. b4 is the one kept.
    expect(r.files.map((f) => f.name)).toEqual(['b3.zip', 'b4.zip']);
    expect(readdirSync(folder).sort()).toEqual(['b1.zip', 'b2.zip', 'b4.zip']);
    expect(readFileSync(join(folder, 'b1.zip'), 'utf8')).toBe('bbbb');
  });

  it('removes none while the number to keep is one that can’t be kept, the newest included (#6459)', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'k1.zip', 1), put(folder, 'k2.zip', 2), put(folder, 'k3.zip', 3)];
    // A record damaged since: none, fewer than none, a fraction, more than offered, not a number at all.
    for (const keep of [0, -1, 0.5, 51, Number.NaN, () => 0]) {
      const r = await pruneBackups(folder, files, keep);
      expect(r).toEqual({ files, problem: null });
      expect(readdirSync(folder).sort()).toEqual(['k1.zip', 'k2.zip', 'k3.zip']);
    }
    // One that can be kept again removes the oldest as before.
    expect((await pruneBackups(folder, files, 2)).files.map((f) => f.name)).toEqual(['k2.zip', 'k3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['k2.zip', 'k3.zip']);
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

  it('keeps the newest backup that has every file the site uses past the number set, while newer ones lack some (#6349)', async () => {
    const folder = temp('folder');
    const kitchen = 'static/assets/kitchen-854c5a0c.png';
    const lacking = (f: ReturnType<typeof put>) => made(f, [], [kitchen]);
    const whole = (f: ReturnType<typeof put>) => made(f, [kitchen]);
    const older = whole(put(folder, 'g1.zip', 1));
    const complete = whole(put(folder, 'g2.zip', 2));
    // Made once a picture's files went missing: it never displaces the last backup that has them.
    const first = lacking(put(folder, 'g3.zip', 3));
    let r = await pruneBackups(folder, [older, complete, first], 1);
    expect(r.files.map((f) => f.name)).toEqual(['g2.zip', 'g3.zip']);
    expect(r.problem).toBeNull();
    // Another backup without them: the one before it goes, the complete one stays.
    const second = lacking(put(folder, 'g4.zip', 4));
    r = await pruneBackups(folder, [...r.files, second], 1);
    expect(r.files.map((f) => f.name)).toEqual(['g2.zip', 'g4.zip']);
    expect(readdirSync(folder).sort()).toEqual(['g2.zip', 'g4.zip']);
    // One of the newest kept has them all: nothing more is kept.
    r = await pruneBackups(folder, [...r.files, whole(put(folder, 'g5.zip', 5))], 1);
    expect(r.files.map((f) => f.name)).toEqual(['g5.zip']);
    // Kept anyway when it is among the newest: not one more besides.
    const files = [whole(put(folder, 'h1.zip', 1)), whole(put(folder, 'h2.zip', 2)), lacking(put(folder, 'h3.zip', 3))];
    expect((await pruneBackups(folder, files, 2)).files.map((f) => f.name)).toEqual(['h2.zip', 'h3.zip']);
    // With more kept, the same: past the newest two that both lack them.
    const more = [
      whole(put(folder, 'i1.zip', 1)),
      whole(put(folder, 'i2.zip', 2)),
      lacking(put(folder, 'i3.zip', 3)),
      lacking(put(folder, 'i4.zip', 4))
    ];
    expect((await pruneBackups(folder, more, 2)).files.map((f) => f.name)).toEqual(['i2.zip', 'i3.zip', 'i4.zip']);
  });

  it('never lets a backup damaged in place since, its size and time as written, displace the last one that has every file (#6433)', async () => {
    const folder = temp('folder');
    const picture = 'static/assets/kitchen-854c5a0c.png';
    const intact = made(put(folder, 'd1.zip', 1), [picture]);
    const damaged = made(put(folder, 'd2.zip', 2), [picture]);
    // One byte of d2 changed after it was written, its size and modification time kept.
    const written = statSync(join(folder, 'd2.zip'));
    writeFileSync(join(folder, 'd2.zip'), 'd2.zi_');
    utimesSync(join(folder, 'd2.zip'), written.atime, written.mtime);
    const newest = { ...put(folder, 'd3.zip', 3), lacking: [picture] };
    const r = await pruneBackups(folder, [intact, damaged, newest], 2);
    // d2 is forgotten and left where it is; d1, the last backup that has the picture, stays.
    expect(r.files.map((f) => f.name)).toEqual(['d1.zip', 'd3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['d1.zip', 'd2.zip', 'd3.zip']);
    // Checked when it was kept for the picture: never said to be unchecked.
    expect(r.files[0]!.unchecked).toBeUndefined();
    expect(lastWith([...r.files].reverse()).holders.map((f) => f.name)).toEqual(['d1.zip']);
  });

  it('keeps the one before a backup kept for files the newest lacks that couldn’t be checked, and three such at most (#6433)', async () => {
    const folder = temp('folder');
    const picture = 'static/assets/kitchen-854c5a0c.png';
    const files = [
      made(put(folder, 'o0.zip', 0), [picture]),
      made(put(folder, 'o1.zip', 1), [picture]),
      made(put(folder, 'o2.zip', 2), [picture]),
      made(put(folder, 'o3.zip', 3), [picture]),
      { ...put(folder, 'o4.zip', 4), lacking: [picture] }
    ];
    // o3 damaged in place since, its size and time kept: only reading it would tell.
    const written = statSync(join(folder, 'o3.zip'));
    writeFileSync(join(folder, 'o3.zip'), 'o3.zi_');
    utimesSync(join(folder, 'o3.zip'), written.atime, written.mtime);
    // Held online only: no block of them on this drive, so reading them would download them.
    const real = fsp.lstat.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'lstat')
      .mockImplementation((async (p: string, ...rest: unknown[]) =>
        Object.assign(await (real as (...a: unknown[]) => Promise<object>)(p, ...rest), { blocks: 0 })) as typeof fsp.lstat);
    let r: Awaited<ReturnType<typeof pruneBackups>>;
    try {
      r = await pruneBackups(folder, files, 1);
    } finally {
      spy.mockRestore();
    }
    // Not read, so not found damaged: o3 can't stand alone for the picture, o2 stays too and the two settle it, o1 is
    // kept for it as well, never displaced by them, and o0 goes.
    expect(r.files.map((f) => [f.name, !!f.unchecked])).toEqual([
      ['o1.zip', true],
      ['o2.zip', true],
      ['o3.zip', true],
      ['o4.zip', false]
    ]);
    expect(readdirSync(folder).sort()).toEqual(['o1.zip', 'o2.zip', 'o3.zip', 'o4.zip']);
    // All three are named, newest first, and the picture is held; one alone is named with nothing said to be held by none.
    expect(lastWith([...r.files].reverse()).holders.map((f) => f.name)).toEqual(['o3.zip', 'o2.zip', 'o1.zip']);
    expect(lastWith([r.files[3]!, r.files[2]!])).toMatchObject({ holders: [{ name: 'o3.zip' }], unheld: 0 });
    // Read once they are on the drive: o3 is found damaged and forgotten, o2, checked, stands alone, and o1 goes.
    r = await pruneBackups(folder, r.files, 1);
    expect(r.files.map((f) => [f.name, !!f.unchecked])).toEqual([
      ['o2.zip', false],
      ['o4.zip', false]
    ]);
    expect(r.files[0]).not.toHaveProperty('unchecked');
    expect(readdirSync(folder).sort()).toEqual(['o2.zip', 'o3.zip', 'o4.zip']);
  });

  it('never lets two backups that couldn’t be checked displace the one before them that could (#6433)', async () => {
    const folder = temp('folder');
    const picture = 'static/assets/kitchen-854c5a0c.png';
    const files = [1, 2, 3, 4].map((n) => made(put(folder, `u${n}.zip`, n), [picture]));
    const newest = { ...put(folder, 'u5.zip', 5), lacking: [picture] };
    // u3 and u4 can't be read now; u2, on the drive, can.
    const real = fsp.lstat.bind(fsp);
    const spy = vi.spyOn(fsp, 'lstat').mockImplementation((async (p: string, ...rest: unknown[]) => {
      const st = await (real as (...a: unknown[]) => Promise<object>)(p, ...rest);
      return ['u3.zip', 'u4.zip'].includes(basename(p)) ? Object.assign(st, { blocks: 0 }) : st;
    }) as typeof fsp.lstat);
    let r: Awaited<ReturnType<typeof pruneBackups>>;
    try {
      r = await pruneBackups(folder, [...files, newest], 1);
    } finally {
      spy.mockRestore();
    }
    // u2, checked, stays for the picture with the two that weren't; u1, older still, goes.
    expect(r.files.map((f) => [f.name, !!f.unchecked])).toEqual([
      ['u2.zip', false],
      ['u3.zip', true],
      ['u4.zip', true],
      ['u5.zip', false]
    ]);
    expect(readdirSync(folder).sort()).toEqual(['u2.zip', 'u3.zip', 'u4.zip', 'u5.zip']);
    // All three are named, the checked one last.
    expect(lastWith([...r.files].reverse()).holders.map((f) => f.name)).toEqual(['u4.zip', 'u3.zip', 'u2.zip']);
  });

  it('keeps the newest backup that has each file the kept ones lack, when different files went missing in turn (#6475)', async () => {
    const folder = temp('folder');
    const winter = 'siteorigin/collections/posts/entries/winter-supper.json';
    const beacon = 'siteorigin/collections/posts/entries/beacon-watch.json';
    // Complete, from before Beacon watch was written; then one made while Winter supper was missing, which has Beacon
    // watch; then one made while Beacon watch was missing.
    const complete = made(put(folder, 'a1.zip', 1), [winter]);
    const withBeacon = made(put(folder, 'a2.zip', 2), [beacon], [winter]);
    const withWinter = made(put(folder, 'a3.zip', 3), [winter], [beacon]);
    let r = await pruneBackups(folder, [complete, withBeacon, withWinter], 1);
    // The newest has Winter supper; the only one with Beacon watch stays for it. The complete one has nothing the
    // newest lacks that a newer one kept doesn't have.
    expect(r.files.map((f) => f.name)).toEqual(['a2.zip', 'a3.zip']);
    expect(readdirSync(folder).sort()).toEqual(['a2.zip', 'a3.zip']);
    // With two kept, a second backup made while Beacon watch is missing still never displaces it.
    const again = made(put(folder, 'a4.zip', 4), [winter], [beacon]);
    r = await pruneBackups(folder, [...r.files, again], 2);
    expect(r.files.map((f) => f.name)).toEqual(['a2.zip', 'a3.zip', 'a4.zip']);
    // Pictures: the newest lacks a new original and an older one, each in a different backup.
    const pictures = temp('pictures');
    const early = 'static/assets/kitchen-854c5a0c.png';
    const late = 'static/assets/yard-1a2b3c4d.png';
    const files = [
      made(put(pictures, 'p1.zip', 1), [early, late]),
      made(put(pictures, 'p2.zip', 2), [late], [early]),
      made(put(pictures, 'p3.zip', 3), [early], [late]),
      made(put(pictures, 'p4.zip', 4), [], [early, late])
    ];
    // The newest with the late picture is p2, and the newest with the early one p3: the complete one, older than both,
    // goes.
    expect((await pruneBackups(pictures, files, 1)).files.map((f) => f.name)).toEqual(['p2.zip', 'p3.zip', 'p4.zip']);
    // Both newer ones lack it: the newest made before it went missing stays, and only that one.
    const never = temp('never');
    const lone = [
      made(put(never, 'n1.zip', 1), [late]),
      made(put(never, 'n2.zip', 2), [], [late]),
      made(put(never, 'n3.zip', 3), [], [late])
    ];
    expect((await pruneBackups(never, lone, 1)).files.map((f) => f.name)).toEqual(['n1.zip', 'n3.zip']);
    // A picture out of use while its original was missing is in no backup made then: once used again and still missing,
    // the older one with it stays, with one or two kept.
    for (const keep of [1, 2]) {
      const unused = temp('unused');
      const files = [
        made(put(unused, 'u1.zip', 1), [early, late]),
        made(put(unused, 'u2.zip', 2), [], [early]),
        made(put(unused, 'u3.zip', 3), [early], [late])
      ];
      const r = await pruneBackups(unused, files, keep);
      expect(r.files.map((f) => f.name)).toEqual(keep === 1 ? ['u1.zip', 'u3.zip'] : ['u1.zip', 'u2.zip', 'u3.zip']);
    }
  });

  it('never takes a backup of a version without the picture for one that has it, after a version restore (#6530)', async () => {
    const project = await makeProject();
    const folder = temp('folder');
    const scratch = temp('scratch');
    const assetsFile = join(project, 'siteorigin', 'assets.json');
    const siteFile = join(project, 'siteorigin', 'site.json');
    const pictures = join(project, 'static', 'assets');
    // The first version, from before the picture was imported.
    const first = { assets: readFileSync(assetsFile, 'utf8'), site: readFileSync(siteFile, 'utf8') };
    const original = 'static/assets/kitchen-854c5a0c.png';
    const copies = [480, 768].map((w) => `static/assets/kitchen-854c5a0c-${w}w.png`);
    const assets = JSON.parse(first.assets);
    assets.assets.kitchen = {
      id: 'kitchen',
      name: 'kitchen',
      kind: 'image',
      file: original,
      mime: 'image/png',
      bytes: 4,
      width: 960,
      height: 640,
      hash: '854c5a0c',
      variants: [480, 768].map((width, i) => ({ width, file: copies[i] }))
    };
    const second = { assets: JSON.stringify(assets), site: JSON.stringify({ ...JSON.parse(first.site), socialImage: 'kitchen' }) };
    const restore = (v: typeof first, files: string[]) => {
      writeFileSync(assetsFile, v.assets);
      writeFileSync(siteFile, v.site);
      rmSync(pictures, { recursive: true, force: true });
      mkdirSync(pictures, { recursive: true });
      for (const f of files) writeFileSync(join(project, f), PNG);
    };
    // A: the second version, with the picture and all its files.
    restore(second, [original, ...copies]);
    const a = await writeBackup({ folder, name: 'storefront-backup-a.zip', capture: capture(project), scratch });
    expect(a).not.toHaveProperty('lacking');
    // B: the first version restored, which never had the picture.
    restore(first, []);
    const b = await writeBackup({ folder, name: 'storefront-backup-b.zip', capture: capture(project), scratch });
    expect(b).not.toHaveProperty('lacking');
    // The second version restored again, with its original moved aside.
    restore(second, copies);
    const c = await writeBackup({ folder, name: 'storefront-backup-c.zip', capture: capture(project), scratch });
    expect(c.lacking).toEqual([original]);
    // The newest made with the original is A, not B: it is the one named, and the one kept past the number.
    expect(lastWith([c, b, a]).holders.map((f) => f.name)).toEqual(['storefront-backup-a.zip']);
    expect(lastWith([c, b])).toEqual({ holders: [], unheld: 1 });
    expect((await pruneBackups(folder, [a, b, c], 2)).files.map((f) => f.name)).toEqual([
      'storefront-backup-a.zip',
      'storefront-backup-b.zip',
      'storefront-backup-c.zip'
    ]);
    const r = await pruneBackups(folder, [a, b, c], 1);
    expect(r.files.map((f) => f.name)).toEqual(['storefront-backup-a.zip', 'storefront-backup-c.zip']);
    expect(readdirSync(folder).sort()).toEqual(['storefront-backup-a.zip', 'storefront-backup-c.zip']);
  });

  it('keeps the backup that holds a file one of the newest lacks, though the newest doesn’t use it (#6530)', async () => {
    const folder = temp('folder');
    const picture = 'static/assets/kitchen-854c5a0c.png';
    // A has the picture, as an older one did; B was made once its original went missing; C once a version without the
    // picture was restored. Only the newest with the picture stays for it.
    const files = [
      made(put(folder, 'w0.zip', 0), [picture]),
      made(put(folder, 'w1.zip', 1), [picture]),
      made(put(folder, 'w2.zip', 2), [], [picture]),
      made(put(folder, 'w3.zip', 3), [])
    ];
    let r = await pruneBackups(folder, files, 2);
    expect(r.files.map((f) => f.name)).toEqual(['w1.zip', 'w2.zip', 'w3.zip']);
    // Once B is no longer among the newest, A goes too.
    r = await pruneBackups(folder, [...r.files, made(put(folder, 'w4.zip', 4), [])], 2);
    expect(r.files.map((f) => f.name)).toEqual(['w3.zip', 'w4.zip']);
    // One of the newest newer than B holds it: nothing more is kept.
    const held = temp('held');
    const again = [
      made(put(held, 'x1.zip', 1), [picture]),
      made(put(held, 'x2.zip', 2), [], [picture]),
      made(put(held, 'x3.zip', 3), [picture])
    ];
    expect((await pruneBackups(held, again, 2)).files.map((f) => f.name)).toEqual(['x2.zip', 'x3.zip']);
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

  it('reads none of the backups it keeps or removes, which a cloud drive may hold online only', async () => {
    const folder = temp('folder');
    const files = [put(folder, 'o1.zip', 1), put(folder, 'o2.zip', 2), put(folder, 'o3.zip', 3)];
    const open = vi.spyOn(fsp, 'open');
    const read = vi.spyOn(fsp, 'readFile');
    try {
      const r = await pruneBackups(folder, files, 2);
      expect(r.files.map((f) => f.name)).toEqual(['o2.zip', 'o3.zip']);
      expect(readdirSync(folder).sort()).toEqual(['o2.zip', 'o3.zip']);
      expect(open).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
      read.mockRestore();
    }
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
    const f = { folder: '/f', name: 'a.zip', size: 3, mtime: 10_000, sha256: 'x', at: 1, held: [] };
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
      files: [
        {
          folder: '/Volumes/Backup',
          name: 'a.zip',
          size: 1,
          mtime: 1,
          sha256: 'ab',
          at: 1,
          lacking: ['static/a.png'],
          held: ['static/b.png']
        }
      ]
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
    // A number kept too large for a number read (#6459) is one that can't be kept, and stays a record once written.
    writeFileSync(file, readFileSync(file, 'utf8').replace('"keep": 7', '"keep": 1e400'));
    const overflowed = new BackupStore(() => file);
    expect(await overflowed.get(key)).toEqual({ ...record, keep: 0 });
    await overflowed.update(key, (r) => r && { ...r, pending: false });
    expect(await new BackupStore(() => file).get(key)).toEqual({ ...record, keep: 0, pending: false });
    await store.update(key, () => null);
    expect(await new BackupStore(() => file).get(key)).toBeNull();
    // A record that can't be used is left out, not read: each field checked.
    for (const bad of [
      { ...record, folder: 3 },
      { ...record, pending: 'yes' },
      { ...record, files: [{ ...record.files[0], sha256: undefined }] },
      { ...record, files: [{ ...record.files[0], mtime: undefined }] },
      { ...record, files: [{ ...record.files[0], mtime: '1' }] },
      // What a backup holds is said of each, as paths (#6530).
      { ...record, files: [{ ...record.files[0], held: undefined }] },
      { ...record, files: [{ ...record.files[0], held: ['static/b.png', 3] }] },
      { ...record, files: [{ ...record.files[0], lacking: 'static/a.png' }] }
    ]) {
      writeFileSync(file, JSON.stringify({ projects: { [key]: bad } }));
      expect(await new BackupStore(() => file).get(key)).toBeNull();
    }
  });
});

describe('the records of every project’s backups', () => {
  it('give a moved project’s record to its new folder, never over one that folder has of its own (#6364)', async () => {
    const file = join(temp('store'), 'project-backups.json');
    const store = new BackupStore(() => file);
    const record = (folder: string) => ({
      folder,
      intervalHours: 24,
      keep: 7,
      lastAt: 5,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: [{ folder, name: 'a.zip', size: 1, mtime: 1, sha256: 'ab', at: 1, held: [] }]
    });
    const was = backupKey('p1', '/clients/mill-road');
    const now = backupKey('p1', '/delivered/mill-road');
    const unrelated = backupKey('p2', '/clients/storefront');
    await store.update(unrelated, () => record('/Volumes/Shop'));
    await store.update(was, () => record('/Volumes/Backup'));
    expect(await store.move(was, now)).toBe(true);
    // Written: the next app run reads it at the new folder alone, and every other project's record as it was.
    const read = new BackupStore(() => file);
    expect(await read.get(now)).toEqual(record('/Volumes/Backup'));
    expect(await read.get(was)).toBeNull();
    expect(await read.get(unrelated)).toEqual(record('/Volumes/Shop'));
    // Nothing kept for the folder it came from: nothing moves.
    expect(await store.move(was, backupKey('p1', '/elsewhere'))).toBe(false);
    expect(await store.get(backupKey('p1', '/elsewhere'))).toBeNull();
    // A folder with a record of its own keeps it, and the other stays where it was.
    const other = backupKey('p1', '/other/mill-road');
    await store.update(other, () => record('/Volumes/Other'));
    expect(await store.move(now, other)).toBe(false);
    expect(await new BackupStore(() => file).get(other)).toEqual(record('/Volumes/Other'));
    expect(await new BackupStore(() => file).get(now)).toEqual(record('/Volumes/Backup'));
  });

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

  it('are never taken as none after a read that wasn’t whole, and keep a record that can’t be used (#6462)', async () => {
    const file = join(temp('store'), 'project-backups.json');
    const record = (folder: string) => ({
      folder,
      intervalHours: 1,
      keep: 7,
      lastAt: 5,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: [{ folder, name: 'a.zip', size: 1, mtime: 1, sha256: 'ab', at: 1, held: [] }]
    });
    const a = backupKey('pA', '/sites/a');
    const b = backupKey('pB', '/sites/b');
    const c = backupKey('pC', '/sites/c');
    const unusable = { ...record('/Volumes/C'), keep: 'seven' };
    const whole = JSON.stringify({ projects: { [a]: record('/Volumes/A'), [c]: unusable } }, null, 2);
    for (const notWhole of [whole.slice(0, -23), '', 'null', '[]', '{}', '{"projects": []}', '{"projects": null}']) {
      writeFileSync(file, notWhole);
      const store = new BackupStore(() => file);
      await expect(store.get(b)).rejects.toThrow(BackupRecordsUnreadable);
      // A project without backups changes nothing, and writes nothing, before or after the file is whole again.
      await expect(store.update(b, (r) => (r ? { ...r, pending: true } : r))).rejects.toThrow(BackupRecordsUnreadable);
      expect(readFileSync(file, 'utf8')).toBe(notWhole);
      writeFileSync(file, whole);
      expect(await store.update(b, (r) => (r ? { ...r, pending: true } : r))).toBeNull();
      expect(readFileSync(file, 'utf8')).toBe(whole);
      // Read again, so what was cut short is never what is kept.
      expect(await store.get(a)).toEqual(record('/Volumes/A'));
    }
    // Another project's change keeps every record, the one that can't be used as it was.
    const store = new BackupStore(() => file);
    await store.update(b, () => record('/Volumes/B'), { asked: true });
    const written = JSON.parse(readFileSync(file, 'utf8')) as { projects: Record<string, unknown> };
    expect(written.projects).toEqual({ [a]: record('/Volumes/A'), [b]: record('/Volumes/B'), [c]: unusable });
    expect(await store.get(c)).toBeNull();
    // Set aside only with its folder.
    await store.setAside('/sites/c');
    expect(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { projects: object }).projects).sort()).toEqual([a, b].sort());
    // Replaced by a record that can be used: one of its own, or one moved there.
    writeFileSync(file, whole);
    await new BackupStore(() => file).update(c, () => record('/Volumes/C'), { asked: true });
    expect(await new BackupStore(() => file).get(c)).toEqual(record('/Volumes/C'));
    writeFileSync(file, whole);
    expect(await new BackupStore(() => file).move(a, c)).toBe(true);
    expect(await new BackupStore(() => file).get(c)).toEqual(record('/Volumes/A'));
    expect(await new BackupStore(() => file).get(a)).toBeNull();
    // A file put back after none was found is read, never written over.
    rmSync(file);
    const fresh = new BackupStore(() => file);
    expect(await fresh.get(a)).toBeNull();
    writeFileSync(file, whole);
    await fresh.update(b, () => record('/Volumes/B'), { asked: true });
    expect(await new BackupStore(() => file).get(a)).toEqual(record('/Volumes/A'));
    // A change taken but not written is written by the next update, though that one changes nothing more.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const retry = new BackupStore(() => file);
      await retry.get(a);
      chmodSync(dirname(file), 0o555);
      try {
        await expect(retry.update(a, (r) => r && { ...r, pending: false })).rejects.toThrow();
      } finally {
        chmodSync(dirname(file), 0o755);
      }
      expect(await retry.update(a, (r) => r)).toEqual({ ...record('/Volumes/A'), pending: false });
      expect(await new BackupStore(() => file).get(a)).toEqual({ ...record('/Volumes/A'), pending: false });
    }
  });

  it('set aside every project kept for a folder made anew, and only those (#6439)', async () => {
    const file = join(temp('store'), 'project-backups.json');
    const record = {
      folder: '/Volumes/Backup',
      intervalHours: 1,
      keep: 1,
      lastAt: 1,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: [{ folder: '/Volumes/Backup', name: 'a.zip', size: 1, mtime: 1, sha256: 'ab', at: 1, held: [] }]
    };
    const store = new BackupStore(() => file);
    const here = [backupKey('p123', '/sites/storefront'), backupKey('p999', '/sites/storefront')];
    const kept = [backupKey('p123', '/sites/storefront-2'), backupKey('p123', '/sites/storefront/inner')];
    for (const k of [...here, ...kept]) await store.update(k, () => record);
    // A removal that couldn't be written changes nothing.
    chmodSync(dirname(file), 0o555);
    try {
      if (process.platform !== 'win32') await expect(store.setAside('/sites/storefront')).rejects.toThrow();
    } finally {
      chmodSync(dirname(file), 0o755);
    }
    for (const k of here) expect(await store.get(k)).toEqual(record);
    await store.setAside('/sites/storefront');
    for (const k of here) expect(await new BackupStore(() => file).get(k)).toBeNull();
    for (const k of kept) expect(await new BackupStore(() => file).get(k)).toEqual(record);
    // In turn with every other change: one asked for just before it is kept.
    const other = backupKey('p555', '/sites/other');
    const adding = store.update(other, () => record);
    await store.setAside('/sites/storefront-2');
    await adding;
    expect(await new BackupStore(() => file).get(other)).toEqual(record);
    expect(await new BackupStore(() => file).get(kept[0]!)).toBeNull();
    // None there: nothing written.
    const before = statSync(file).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await store.setAside('/sites/storefront');
    expect(statSync(file).mtimeMs).toBe(before);
  });

  it('puts back records set aside for a folder, each only where none has been kept since (#6472)', async () => {
    const file = join(temp('store'), 'project-backups.json');
    // Records this app can't use (a newer one's): one for the folder, one for another.
    const odd = backupKey('p777', '/sites/storefront');
    const unrelated = backupKey('p888', '/sites/unrelated');
    const newer = { made: 'by a newer app' };
    writeFileSync(file, JSON.stringify({ projects: { [odd]: newer, [unrelated]: newer } }));
    const kept = () => JSON.parse(readFileSync(file, 'utf8')).projects;
    const store = new BackupStore(() => file);
    const record = {
      folder: '/backups',
      intervalHours: 1,
      keep: 2,
      lastAt: 5,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: []
    };
    const here = [backupKey('p123', '/sites/storefront'), backupKey('p999', '/sites/storefront')];
    for (const k of here) await store.update(k, () => record);
    const token = await store.setAside('/sites/storefront');
    expect(token).toMatch(/^[a-f0-9]{32}$/);
    // Kept on disk as the claim, the one that can't be used among them.
    expect(JSON.parse(readFileSync(file, 'utf8')).claims).toEqual({
      [token!]: { dir: '/sites/storefront', projects: { ...Object.fromEntries(here.map((k) => [k, record])), [odd]: newer } }
    });
    expect(kept()[odd]).toBeUndefined();
    // One kept as its key since: it stays as it is.
    const since = { ...record, keep: 9 };
    await store.update(here[1]!, () => since);
    await store.putBack(token!);
    expect(await new BackupStore(() => file).get(here[0]!)).toEqual(record);
    expect(await new BackupStore(() => file).get(here[1]!)).toEqual(since);
    expect(kept()[odd]).toEqual(newer);
    expect(JSON.parse(readFileSync(file, 'utf8')).claims).toBeUndefined();
    // None to set aside: no claim.
    expect(await store.setAside('/sites/elsewhere')).toBeNull();
    // A put-back the disk refuses is still taken, and written with the next change.
    const again = await store.setAside('/sites/storefront');
    if (process.platform !== 'win32') {
      chmodSync(dirname(file), 0o555);
      try {
        await expect(store.putBack(again!)).rejects.toThrow();
      } finally {
        chmodSync(dirname(file), 0o755);
      }
      expect(await store.get(here[0]!)).toEqual(record);
      // Written with the next write, even one that changes nothing, and never losing a record that can't be used.
      await store.update(unrelated, (r) => r);
      expect(await new BackupStore(() => file).get(here[0]!)).toEqual(record);
      expect(kept()[odd]).toEqual(newer);
      expect(kept()[unrelated]).toEqual(newer);
      expect(JSON.parse(readFileSync(file, 'utf8')).claims).toBeUndefined();
    }
  });

  it('settle what was set aside for a ZIP file an app run stopped unpacking, as the folder says (#6533)', async () => {
    const file = join(temp('store'), 'project-backups.json');
    const sites = temp('sites');
    const dir = join(sites, 'storefront');
    const key = backupKey('p123', dir);
    const odd = backupKey('p777', dir);
    const newer = { made: 'by a newer app' };
    const record = {
      folder: '/backups',
      intervalHours: 1,
      keep: 2,
      lastAt: 5,
      failure: null,
      pruneProblem: null,
      pending: true,
      files: []
    };
    const written = () => JSON.parse(readFileSync(file, 'utf8')) as { projects: Record<string, unknown>; claims?: object };
    const mark = (token: string) => join(dir, '.siteorigin', `unpacked-${token}`);
    /** A ZIP file's unpacking into `dir` begun, its copy marked, then the app stopped: `landed` once moved into place. */
    const stopped = async (landed: boolean) => {
      const store = new BackupStore(() => file);
      const token = (await store.setAside(dir))!;
      const staged = join(temp('open'), 'staged');
      mkdirSync(staged);
      await markUnpacked(staged, token);
      if (landed) renameSync(staged, dir);
      return token;
    };
    writeFileSync(file, JSON.stringify({ projects: { [key]: record, [odd]: newer } }));
    // Stopped before the move, with nothing in the folder since: kept aside, and on disk, until something is.
    await stopped(false);
    expect(await new BackupStore(() => file).get(key)).toBeNull();
    expect(written().projects).toEqual({});
    // The empty folder claimed for the copy says nothing of where the copy went.
    mkdirSync(dir);
    expect(await new BackupStore(() => file).get(key)).toBeNull();
    // The project put back: its records are its own again, the one that can't be used as it was.
    writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    expect(await new BackupStore(() => file).get(key)).toEqual(record);
    expect(written()).toEqual({ projects: { [key]: record, [odd]: newer } });
    rmSync(dir, { recursive: true });

    // Stopped once the copy was in place: dropped, and its mark with them.
    const landed = await stopped(true);
    expect(existsSync(mark(landed))).toBe(true);
    expect(await new BackupStore(() => file).update(key, (r) => r)).toBeNull();
    expect(written()).toEqual({ projects: {} });
    expect(existsSync(mark(landed))).toBe(false);
    expect(readdirSync(join(dir, '.siteorigin'))).toEqual([]);
    rmSync(dir, { recursive: true });

    // The copy moved away and found again elsewhere (#6364): its mark says it is the copy, so nothing moves with it.
    writeFileSync(file, JSON.stringify({ projects: { [key]: record } }));
    await stopped(true);
    const elsewhere = join(sites, 'storefront-moved');
    renameSync(dir, elsewhere);
    expect(await new BackupStore(() => file).move(key, backupKey('p123', elsewhere))).toBe(false);
    expect(written()).toEqual({ projects: {} });
    rmSync(elsewhere, { recursive: true });
    // Found in a folder that says nothing: nothing moves, and the folder can be found again.
    writeFileSync(file, JSON.stringify({ projects: { [key]: record } }));
    await stopped(false);
    mkdirSync(elsewhere);
    await expect(new BackupStore(() => file).move(key, backupKey('p123', elsewhere))).rejects.toThrow();
    // The project itself found there, with no mark: its records go with it.
    writeFileSync(join(elsewhere, 'siteorigin.project.json'), '{}');
    expect(await new BackupStore(() => file).move(key, backupKey('p123', elsewhere))).toBe(true);
    expect(written()).toEqual({ projects: { [backupKey('p123', elsewhere)]: record } });
    rmSync(elsewhere, { recursive: true });

    // Unpacked into the folder again: a claim left there stays as it is unless the new copy lands.
    writeFileSync(file, JSON.stringify({ projects: { [key]: record } }));
    const left = await stopped(false);
    const store = new BackupStore(() => file);
    mkdirSync(dir);
    const again = (await store.setAside(dir))!;
    expect(again).toMatch(/^[a-f0-9]{32}$/);
    expect(written().claims).toEqual({ [left]: { dir, projects: { [key]: record } }, [again]: { dir, projects: {} } });
    // Never settled from the folder while a copy is on the way, whatever is there now.
    writeFileSync(join(dir, 'theirs.txt'), '');
    expect(await store.get(key)).toBeNull();
    rmSync(join(dir, 'theirs.txt'));
    await store.putBack(again);
    expect(written()).toEqual({ projects: {}, claims: { [left]: { dir, projects: { [key]: record } } } });
    const third = (await store.setAside(dir))!;
    await store.landed(third, dir);
    expect(written()).toEqual({ projects: {} });
    rmSync(dir, { recursive: true });

    // A claim's key that is no token this app made is never part of a path, and never lost.
    const foreign = { dir, projects: { [key]: record } };
    writeFileSync(file, JSON.stringify({ projects: {}, claims: { '../../outside': foreign } }));
    mkdirSync(dir);
    writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    expect(await new BackupStore(() => file).update(key, (r) => r)).toBeNull();
    expect(written()).toEqual({ projects: {}, claims: { '../../outside': foreign } });
    rmSync(dir, { recursive: true });

    // A copy that landed on a retry, the first try's claim left too: found elsewhere, it takes neither one's records.
    writeFileSync(file, JSON.stringify({ projects: { [key]: record } }));
    const first = await stopped(false);
    const retry = await stopped(true);
    expect(Object.keys(written().claims!)).toEqual([first, retry]);
    renameSync(dir, elsewhere);
    expect(await new BackupStore(() => file).move(key, backupKey('p123', elsewhere))).toBe(false);
    expect(written()).toEqual({ projects: {}, claims: { [first]: { dir, projects: { [key]: record } } } });
    rmSync(elsewhere, { recursive: true });
    // In its own folder, every claim on it goes.
    await stopped(true);
    expect(await new BackupStore(() => file).get(key)).toBeNull();
    expect(written()).toEqual({ projects: {} });
    rmSync(dir, { recursive: true });

    // Moved back as a switch is called off: a claim on the folder it leaves that can't be told never keeps its record.
    const back = join(sites, 'storefront-back');
    const claim = { dir: back, projects: {} };
    writeFileSync(file, JSON.stringify({ projects: { [backupKey('p123', back)]: record }, claims: { ['c'.repeat(32)]: claim } }));
    expect(await new BackupStore(() => file).move(backupKey('p123', back), key)).toBe(true);
    expect(written()).toEqual({ projects: { [key]: record }, claims: { ['c'.repeat(32)]: claim } });

    // Landed, but the disk refuses to drop the claim: the mark stays, so the next app run drops it.
    if (process.platform !== 'win32') {
      writeFileSync(file, JSON.stringify({ projects: { [key]: record } }));
      const refused = new BackupStore(() => file);
      const token = (await refused.setAside(dir))!;
      const staged = join(temp('open'), 'staged');
      mkdirSync(staged);
      await markUnpacked(staged, token);
      renameSync(staged, dir);
      chmodSync(dirname(file), 0o555);
      try {
        await expect(refused.landed(token, dir)).rejects.toThrow();
      } finally {
        chmodSync(dirname(file), 0o755);
      }
      expect(await refused.get(key)).toBeNull();
      expect(existsSync(mark(token))).toBe(true);
      expect(await new BackupStore(() => file).get(key)).toBeNull();
      expect(written()).toEqual({ projects: {} });
      expect(existsSync(mark(token))).toBe(false);
    }
  });

  it('mark only the copy being unpacked, never with the mark of a folder tried before (#6533)', async () => {
    const staged = temp('staged');
    const first = 'a'.repeat(32);
    const second = 'b'.repeat(32);
    await markUnpacked(staged, first);
    writeFileSync(join(staged, '.siteorigin', 'other'), 'kept');
    await markUnpacked(staged, second);
    expect(readdirSync(join(staged, '.siteorigin')).sort()).toEqual(['other', `unpacked-${second}`]);
    await markUnpacked(staged, null);
    expect(readdirSync(join(staged, '.siteorigin'))).toEqual(['other']);
    // Nothing to mark and no folder for it: none made.
    const bare = temp('bare');
    await markUnpacked(bare, null);
    expect(readdirSync(bare)).toEqual([]);
  });
});

describe('a copy the project changed during', () => {
  // A disk's timestamps can trail Date.now() by more than a millisecond. Put each copy boundary
  // between writes, and prove the previous write alone cannot make the next assertion pass.
  const beginCopy = async (source: string, copy: string) => {
    await new Promise((r) => setTimeout(r, 20));
    const began = Date.now();
    await new Promise((r) => setTimeout(r, 20));
    expect(await changedDuringCopy(source, copy, began)).toBe(false);
    return began;
  };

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
    const soon = await beginCopy(source, copy);
    writeFileSync(join(source, 'siteorigin', 'pages', 'about.json'), '{}');
    const touched = await changedDuringCopy(source, copy, soon);
    expect(touched).toBe(true);
    // Only its status changed (a mode, a rename back): its change time moves, not its write time.
    const beforeMode = await beginCopy(source, copy);
    chmodSync(join(source, 'siteorigin', 'site.json'), 0o600);
    expect(await changedDuringCopy(source, copy, beforeMode)).toBe(process.platform !== 'win32');
    // A file added at the top changes the project folder's time.
    const beforeReadme = await beginCopy(source, copy);
    writeFileSync(join(source, 'README.md'), 'new');
    expect(await changedDuringCopy(source, copy, beforeReadme)).toBe(true);
    // Removed since.
    rmSync(join(source, 'siteorigin', 'pages', 'home.json'));
    expect(await changedDuringCopy(source, copy, later)).toBe(true);
  });

  // Another folder may have been read in its place meanwhile (#6449). Windows keeps a folder's change time otherwise.
  it.skipIf(process.platform === 'win32')('is told by the project folder moved away and back since it began', async () => {
    const source = temp('source');
    writeFileSync(join(source, 'site.json'), '{}');
    const copy = temp('copy');
    copyTree(source, copy);
    const began = await beginCopy(source, copy);
    renameSync(source, `${source}-away`);
    renameSync(`${source}-away`, source);
    expect(await changedDuringCopy(source, copy, began)).toBe(true);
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
