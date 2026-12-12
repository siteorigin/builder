/**
 * Whether a project has a copy off this computer (#5514): a Git remote elsewhere holding the project, a cloud drive's
 * synced folder, and how Project health and Saved versions say it (backupSummary).
 */
import * as fs from 'node:fs';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import git from 'isomorphic-git';
import { afterEach, describe, expect, it } from 'vitest';
import {
  gitRemoteHost,
  isWithin,
  offMachineCopies,
  remoteHost,
  remoteUrls,
  sameDisk,
  syncedProvider,
  type Machine
} from '../../src/main/project/backup-status';
import { backupsOffMachine, backupSummary, type AutomaticBackup, type BackupStatus } from '@shared/backup';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-backup-status-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const mkdir = (...parts: string[]) => {
  const d = join(...parts);
  mkdirSync(d, { recursive: true });
  return d;
};

const author = { name: 'Test', email: 'test@example.com' };

/**
 * A Git repository at `repo` with the project folder `project` (inside it) checked in or not, and a remote `url`
 * pushed to (a remote-tracking branch) or not.
 */
async function repoWith(
  repo: string,
  project: string,
  opts: { url?: string; tracked?: boolean; pushed?: boolean; remote?: string; pushedId?: string; pushedDocs?: string[] }
) {
  await git.init({ fs, dir: repo, defaultBranch: 'main' });
  writeProject(project);
  writeFileSync(join(repo, 'README.md'), 'hello');
  await git.add({ fs, dir: repo, filepath: 'README.md' });
  const rel = relative(repo, project).split('\\').join('/');
  const at = (file: string) => (rel ? `${rel}/${file}` : file);
  // What was pushed: the project as it is here, or another project (another ID) at the same path, or its manifest alone.
  if (opts.pushedId) writeFileSync(join(project, 'siteorigin.project.json'), JSON.stringify({ projectId: opts.pushedId }));
  if (opts.tracked !== false) {
    await git.add({ fs, dir: repo, filepath: at('siteorigin.project.json') });
    for (const doc of opts.pushedDocs ?? DOCUMENTS) await git.add({ fs, dir: repo, filepath: at(`siteorigin/${doc}`) });
  }
  const oid = await git.commit({ fs, dir: repo, message: 'first', author });
  if (opts.pushedId) writeProject(project);
  const remote = opts.remote ?? 'origin';
  if (opts.url) await git.setConfig({ fs, dir: repo, path: `remote.${remote}.url`, value: opts.url });
  if (opts.pushed !== false) await git.writeRef({ fs, dir: repo, ref: `refs/remotes/${remote}/main`, value: oid, force: true });
}

/** The documents a project can't open without. */
const DOCUMENTS = ['site.json', 'tokens.json', 'assets.json', 'pages/home.json'];

/** A project's manifest and documents at `dir`, as this computer has it. */
function writeProject(dir: string) {
  mkdir(dir, 'siteorigin');
  writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ projectId: 'p-storefront' }));
  mkdir(dir, 'siteorigin', 'pages');
  for (const doc of DOCUMENTS) writeFileSync(join(dir, 'siteorigin', doc), '{}');
  writeFileSync(join(dir, 'siteorigin', 'site.json'), JSON.stringify({ homePageId: 'home' }));
  writeFileSync(join(dir, 'siteorigin', 'pages', 'about.json'), '{}');
}

describe('a Git remote elsewhere', () => {
  it('is an address on another computer, never a folder or this computer', () => {
    expect(remoteHost('https://github.com/acme/site.git')).toBe('github.com');
    expect(remoteHost('https://user:token@gitlab.example.com:8443/acme/site.git')).toBe('gitlab.example.com');
    expect(remoteHost('git@github.com:acme/site.git')).toBe('github.com');
    expect(remoteHost('ssh://git@bitbucket.org/acme/site.git')).toBe('bitbucket.org');
    expect(remoteHost('/Volumes/Backup/site.git')).toBeNull();
    expect(remoteHost('../site.git')).toBeNull();
    expect(remoteHost('file:///Users/ana/site.git')).toBeNull();
    expect(remoteHost('C:\\repos\\site.git')).toBeNull();
    // A Windows drive-relative path is no scp-like host called "d".
    expect(remoteHost('D:repos/site.git')).toBeNull();
    expect(remoteHost('\\\\server\\share\\site.git')).toBeNull();
    expect(remoteHost('http://localhost:3000/site.git')).toBeNull();
    expect(remoteHost('http://127.0.0.1/site.git')).toBeNull();
    expect(remoteHost('ssh://git@[::1]/site.git')).toBeNull();
    expect(remoteHost('')).toBeNull();
    // This computer by its own name or network address: a Git server on it is no copy elsewhere.
    const self = { names: ['studio-mac.local', 'studio-mac'], addresses: ['192.168.1.20', 'fe80::1'] };
    expect(remoteHost('git@studio-mac.local:/srv/git/site.git', self)).toBeNull();
    expect(remoteHost('ssh://git@Studio-Mac/srv/git/site.git', self)).toBeNull();
    expect(remoteHost('https://192.168.1.20/site.git', self)).toBeNull();
    expect(remoteHost('ssh://git@[fe80::1]/site.git', self)).toBeNull();
    expect(remoteHost('git@nas.local:/volume1/site.git', self)).toBe('nas.local');
    // By default, this computer's own name.
    expect(remoteHost(`git@${hostname()}:/srv/git/site.git`)).toBeNull();
  });

  it('is read from the remotes in a Git config by name, not from other sections', () => {
    const config = [
      '[core]',
      '\turl = https://not-a-remote.example.com/x.git',
      '[remote "origin"]',
      '\turl = git@github.com:acme/site.git',
      '\tfetch = +refs/heads/*:refs/remotes/origin/*',
      '[remote "backup"]',
      '\tpushurl = "/Volumes/Backup/site.git"',
      '[branch "main"]',
      '\turl = https://branch.example.com/not-a-remote.git',
      '\tremote = origin'
    ].join('\n');
    // A push address is not where the remote-tracking branches were read from: left out.
    expect(remoteUrls(config)).toEqual([{ name: 'origin', url: 'git@github.com:acme/site.git' }]);
    expect(remoteUrls('[remote "mirror"]\n\turl = "/Volumes/Mirror/site.git"\n\tpushurl = https://github.com/acme/site.git\n')).toEqual([
      { name: 'mirror', url: '/Volumes/Mirror/site.git' }
    ]);
  });

  it('holds a project checked in to the repository above it, once pushed to', async () => {
    const repo = temp();
    const project = join(repo, 'sites', 'storefront');
    await repoWith(repo, project, { url: 'https://github.com/acme/site.git' });
    expect(await gitRemoteHost(project)).toBe('github.com');
  });

  it('is found past a remote on this computer that comes first', async () => {
    const repo = temp();
    const project = join(repo, 'site');
    await repoWith(repo, project, { url: '/Volumes/Backup/site.git' });
    await git.setConfig({ fs, dir: repo, path: 'remote.github.url', value: 'git@github.com:acme/site.git' });
    await git.writeRef({ fs, dir: repo, ref: 'refs/remotes/github/main', value: await git.resolveRef({ fs, dir: repo, ref: 'HEAD' }) });
    expect(await gitRemoteHost(project)).toBe('github.com');
  });

  it('holds nothing of a project the repository doesn’t have checked in (an ignored folder)', async () => {
    const repo = temp();
    const project = join(repo, 'ignored', 'storefront');
    await repoWith(repo, project, { url: 'https://github.com/acme/monorepo.git', tracked: false });
    expect(await gitRemoteHost(project)).toBeNull();
  });

  it('holds nothing of a project only staged or committed here, never pushed', async () => {
    const repo = temp();
    const project = join(repo, 'new-site');
    // The repository was fetched before the project was made: the remote has no project in it.
    await repoWith(repo, project, { url: 'https://github.com/acme/monorepo.git', tracked: false });
    await git.add({ fs, dir: repo, filepath: 'new-site/siteorigin.project.json' });
    expect(await gitRemoteHost(project)).toBeNull();
    await git.commit({ fs, dir: repo, message: 'add the site', author });
    expect(await gitRemoteHost(project)).toBeNull();
  });

  it('holds nothing when what the remote has at the path is another project, a manifest alone, or part of the project', async () => {
    const other = temp();
    await repoWith(other, join(other, 'site'), { url: 'https://github.com/acme/site.git', pushedId: 'p-someone-else' });
    expect(await gitRemoteHost(join(other, 'site'))).toBeNull();
    const bare = temp();
    await repoWith(bare, join(bare, 'site'), { url: 'https://github.com/acme/site.git', pushedDocs: [] });
    expect(await gitRemoteHost(join(bare, 'site'))).toBeNull();
    // A first commit of some of its documents: a checkout of it wouldn't open.
    for (const missing of DOCUMENTS) {
      const part = temp();
      const docs = DOCUMENTS.filter((d) => d !== missing);
      await repoWith(part, join(part, 'site'), { url: 'https://github.com/acme/site.git', pushedDocs: docs });
      expect(await gitRemoteHost(join(part, 'site')), missing).toBeNull();
    }
    // Another page, but not the Home page its site names.
    const noHome = temp();
    await repoWith(noHome, join(noHome, 'site'), {
      url: 'https://github.com/acme/site.git',
      pushedDocs: ['site.json', 'tokens.json', 'assets.json', 'pages/about.json']
    });
    expect(await gitRemoteHost(join(noHome, 'site'))).toBeNull();
  });

  it('holds nothing from a remote never pushed to nor fetched from', async () => {
    const repo = temp();
    const project = join(repo, 'site');
    await repoWith(repo, project, { url: 'https://github.com/acme/site.git', pushed: false });
    expect(await gitRemoteHost(project)).toBeNull();
  });

  it('is found through a linked worktree, whose index and common folder are its own', async () => {
    const repo = temp();
    await repoWith(repo, join(repo, 'site'), { url: 'https://github.com/acme/site.git' });
    // A linked worktree: its `.git` file names its folder in the repository (relative), whose commondir leads back.
    const linked = mkdir(temp(), 'linked');
    writeProject(join(linked, 'site'));
    const wtGit = mkdir(repo, '.git', 'worktrees', 'linked');
    writeFileSync(join(wtGit, 'commondir'), '../..\n');
    copyFileSync(join(repo, '.git', 'index'), join(wtGit, 'index'));
    writeFileSync(join(wtGit, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(linked, '.git'), `gitdir: ${relative(linked, wtGit)}\n`);
    expect(await gitRemoteHost(join(linked, 'site'))).toBe('github.com');
  });

  it('is not Builder’s own Git of saved versions inside the project, nor where the website is published', async () => {
    const project = temp();
    mkdir(project, '.siteorigin', 'versions.git');
    writeFileSync(join(project, '.siteorigin', 'versions.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/site.git\n');
    writeFileSync(
      join(project, '.siteorigin', 'remote.json'),
      JSON.stringify({
        binding: { id: 'b1', provider: 'https-git', url: 'https://github.com/acme/site.git', branch: 'siteorigin-publish', site: null }
      })
    );
    expect(await offMachineCopies(project, { platform: 'linux', home: temp(), env: {} })).toEqual([]);
  });
});

describe('a cloud drive’s synced folder', () => {
  it('is iCloud Drive or a File Provider folder on macOS, by its folder and never a sibling with a longer name', async () => {
    const home = temp();
    const mac: Machine = { platform: 'darwin', home, env: {} };
    const icloud = mkdir(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Sites', 'storefront');
    expect(await syncedProvider(icloud, mac)).toBe('iCloud Drive');
    expect(await syncedProvider(mkdir(home, 'Library', 'CloudStorage', 'Dropbox-Personal', 'storefront'), mac)).toBe('Dropbox');
    expect(await syncedProvider(mkdir(home, 'Library', 'CloudStorage', 'OneDrive-Acme', 'storefront'), mac)).toBe('OneDrive');
    expect(await syncedProvider(mkdir(home, 'Library', 'CloudStorage', 'GoogleDrive-ana@example.com', 'My Drive'), mac)).toBe(
      'Google Drive'
    );
    // A folder whose name only starts with the drive's.
    expect(await syncedProvider(mkdir(home, 'Library', 'Mobile Documents2', 'storefront'), mac)).toBeNull();
    // A folder merely called Dropbox is not taken as synced.
    expect(await syncedProvider(mkdir(home, 'Dropbox', 'storefront'), mac)).toBeNull();
    expect(await syncedProvider(mkdir(home, 'Documents', 'storefront'), mac)).toBeNull();
  });

  it('is each of Dropbox’s folders wherever its own record says they are', async () => {
    const home = temp();
    const personal = mkdir(temp(), 'Dropbox');
    const business = mkdir(temp(), 'Company Dropbox');
    mkdir(home, '.dropbox');
    writeFileSync(
      join(home, '.dropbox', 'info.json'),
      JSON.stringify({ personal: { path: personal }, business: { path: business, host: 1 } })
    );
    const linux: Machine = { platform: 'linux', home, env: {} };
    expect(await syncedProvider(mkdir(personal, 'sites', 'storefront'), linux)).toBe('Dropbox');
    expect(await syncedProvider(mkdir(business, 'sites', 'storefront'), linux)).toBe('Dropbox');
    expect(await syncedProvider(mkdir(home, 'sites'), linux)).toBeNull();
    // A record that can't be read finds nothing.
    writeFileSync(join(home, '.dropbox', 'info.json'), '{not json');
    expect(await syncedProvider(mkdir(business, 'sites', 'storefront'), linux)).toBeNull();
  });

  it('compares folders by whole names, and on Windows by either separator and any case', () => {
    expect(isWithin('C:\\Users\\Ana\\OneDrive\\Sites', 'C:\\Users\\Ana\\OneDrive', 'win32')).toBe(true);
    expect(isWithin('c:\\users\\ana\\onedrive', 'C:\\Users\\Ana\\OneDrive\\', 'win32')).toBe(true);
    expect(isWithin('C:\\Users\\Ana\\OneDrive/Sites', 'C:\\Users\\Ana\\OneDrive', 'win32')).toBe(true);
    expect(isWithin('C:\\Users\\Ana\\OneDrive - Acme\\Sites', 'C:\\Users\\Ana\\OneDrive', 'win32')).toBe(false);
    expect(isWithin('/home/ana/Dropbox/site', '/home/ana/Dropbox', 'linux')).toBe(true);
    expect(isWithin('/home/ana/dropbox/site', '/home/ana/Dropbox', 'linux')).toBe(false);
    expect(isWithin('/home/ana/Dropbox2', '/home/ana/Dropbox', 'linux')).toBe(false);
    expect(isWithin('/anything', '', 'linux')).toBe(false);
  });

  it('counts on its own or beside a Git remote', async () => {
    const home = temp();
    const synced = mkdir(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'storefront');
    const mac: Machine = { platform: 'darwin', home, env: {} };
    expect(await offMachineCopies(synced, mac)).toEqual([{ kind: 'synced', provider: 'iCloud Drive' }]);

    const repo = mkdir(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'repo');
    await repoWith(repo, join(repo, 'site'), { url: 'https://github.com/acme/site.git' });
    expect(await offMachineCopies(join(repo, 'site'), mac)).toEqual([
      { kind: 'git', host: 'github.com' },
      { kind: 'synced', provider: 'iCloud Drive' }
    ]);
    const plain = temp();
    await repoWith(plain, join(plain, 'site'), { url: 'https://github.com/acme/site.git' });
    expect(await offMachineCopies(join(plain, 'site'), mac)).toEqual([{ kind: 'git', host: 'github.com' }]);
  });

  it('tells two folders on the same disk, and says nothing of one it can’t look at', async () => {
    const a = temp();
    expect(await sameDisk(a, mkdir(a, 'b'))).toBe(true);
    expect(await sameDisk(a, join(a, 'missing'))).toBeNull();
    // Another file system altogether.
    if (process.platform !== 'win32') expect(await sameDisk(a, '/dev')).toBe(false);
  });
});

describe('what the status says', () => {
  const auto = (over: Partial<AutomaticBackup> = {}): AutomaticBackup => ({
    folder: '/Volumes/Backup',
    intervalHours: 24,
    keep: 7,
    provider: null,
    sameDisk: false,
    lastAt: Date.UTC(2026, 11, 10, 9),
    lastFile: 'storefront-backup-2026-12-10T09-00-00Z-abc123.zip',
    count: 3,
    failure: null,
    pruneProblem: null,
    running: false,
    ...over
  });
  const status = (over: Partial<BackupStatus> = {}): BackupStatus => ({ copies: [], automatic: null, ...over });

  it('warns when nothing is kept off this computer, of the editable project', () => {
    const s = backupSummary(status());
    expect(s.tone).toBe('warn');
    expect(s.title).toBe('Only on this computer.');
    expect(s.detail).toContain('No backup or synced copy');
    expect(s.detail).not.toMatch(/\bGit\b/);
    expect(s.detail).toMatch(/the editable project goes with it\.$/);
  });

  it('is a copy off this computer for a Git remote or a synced folder, said as found, not as checked', () => {
    const git = backupSummary(status({ copies: [{ kind: 'git', host: 'github.com' }] }));
    expect(git).toMatchObject({ tone: 'ok', title: 'A copy is kept off this computer.' });
    expect(git.detail).toContain('Commit and push to keep that copy up to date.');
    expect(backupSummary(status({ copies: [{ kind: 'synced', provider: 'Dropbox' }] }))).toMatchObject({
      tone: 'ok',
      detail: 'The project folder is in Dropbox, which keeps a copy while it syncs.'
    });
  });

  it('is backed up off this computer only once a checked backup is in a folder on another disk or a synced one', () => {
    // Another disk is said as one: a disk kept with this computer can be lost with it.
    const off = backupSummary(status({ automatic: auto() }));
    expect(off).toMatchObject({ tone: 'ok', title: 'Backed up to another disk.' });
    expect(off.detail).toContain('A disk kept with this computer, or another partition of its own drive, can be lost with it');
    expect(backupSummary(status({ automatic: auto({ provider: 'Dropbox' }) })).title).toBe('Backed up off this computer.');
    // With another copy off this computer as well, that is what is said first.
    expect(backupSummary(status({ automatic: auto(), copies: [{ kind: 'git', host: 'github.com' }] })).title).toBe(
      'Backed up off this computer.'
    );
    expect(off.detail).toContain('Every day, a ZIP file of the project goes to /Volumes/Backup, and the newest 7 are kept.');
    expect(off.detail).toContain('The folder holds 3 of this project’s backups.');
    expect(backupsOffMachine(auto({ sameDisk: true, provider: 'iCloud Drive' }))).toBe(true);
    // None made yet, all gone from the folder, or the folder's disk unknown: not counted.
    expect(backupSummary(status({ automatic: auto({ lastAt: null, count: 0, lastFile: null }) }))).toMatchObject({
      tone: 'warn',
      title: 'The first backup is on its way.'
    });
    expect(backupSummary(status({ automatic: auto({ count: 0 }) }))).toMatchObject({
      tone: 'warn',
      title: 'No backup is in the backup folder.'
    });
    expect(backupsOffMachine(auto({ sameDisk: null }))).toBe(false);
  });

  it('warns of backups on the same disk as the project, unless the folder syncs elsewhere', () => {
    expect(backupSummary(status({ automatic: auto({ sameDisk: true }) }))).toMatchObject({
      tone: 'warn',
      title: 'Backups stay on this computer.'
    });
    expect(backupSummary(status({ automatic: auto({ sameDisk: true, provider: 'iCloud Drive' }) }))).toMatchObject({
      tone: 'ok',
      detail: expect.stringContaining('/Volumes/Backup, which iCloud Drive syncs')
    });
  });

  it('says a failure first, with when the last good backup was made', () => {
    const lastAt = Date.UTC(2026, 11, 9, 14, 30);
    const s = backupSummary(
      status({
        copies: [{ kind: 'git', host: 'github.com' }],
        automatic: auto({ lastAt, failure: { message: 'The drive is gone.', at: lastAt + 1e9 } })
      })
    );
    expect(s.tone).toBe('danger');
    expect(s.detail).toMatch(/^The drive is gone\. The last good backup was made /);
    expect(s.detail).toContain(new Date(lastAt).toLocaleString());
    expect(s.detail).not.toContain(new Date(lastAt + 1e9).toLocaleString());
    // Failing before any backup: no last good one is named.
    expect(backupSummary(status({ automatic: auto({ lastAt: null, failure: { message: 'Gone.', at: 1 } }) })).detail).toBe('Gone.');
  });

  it('never joins facts with a middle dot or a character standing in for one', () => {
    const all = [
      status(),
      status({ automatic: auto() }),
      status({ automatic: auto({ sameDisk: true, lastAt: null, count: 0 }) }),
      status({
        copies: [
          { kind: 'git', host: 'github.com' },
          { kind: 'synced', provider: 'Dropbox' }
        ],
        automatic: auto()
      }),
      status({ automatic: auto({ failure: { message: 'Gone.', at: 1 } }) })
    ];
    for (const s of all) {
      const { title, detail } = backupSummary(s);
      // The folder's path aside, which is a path.
      expect(`${title} ${detail}`.replaceAll('/Volumes/Backup', '')).not.toMatch(/[·•|]| [-–—/] /);
    }
  });
});
