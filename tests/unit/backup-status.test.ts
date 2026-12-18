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
import {
  backupsOffMachine,
  backupSummary,
  FIRST_MAKING,
  lackingNote,
  type AutomaticBackup,
  type BackupStatus
} from '@shared/backup';
import { dayAndTime, lowerDay } from '@shared/when';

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

  it('is not SiteOrigin Studio’s own Git of saved versions inside the project, nor where the website is published', async () => {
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
    newestAt: over.lastAt === undefined ? Date.UTC(2026, 11, 10, 9) : over.lastAt,
    newestFile: 'storefront-backup-2026-12-10T09-00-00Z-abc123.zip',
    newerMissing: false,
    count: 3,
    failure: null,
    pruneProblem: null,
    lacking: 0,
    lastWith: [],
    unheld: 0,
    running: false,
    ...over
  });
  const status = (over: Partial<BackupStatus> = {}): BackupStatus => ({ copies: [], automatic: null, ...over });
  // A time as the facts say it, and inside a sentence.
  const when = (at: number) => dayAndTime(new Date(at).toISOString());
  const inSentence = (at: number) => {
    const said = when(at);
    const cut = said.lastIndexOf(', ');
    return `${lowerDay(said.slice(0, cut))} at ${said.slice(cut + 2)}`;
  };
  const SAME_DRIVE = 'The backup folder is on the same drive as the project, so losing this computer loses both.';

  it('never calls a backup made without files the site uses good, and says which one has them (#6349)', () => {
    const kept = 'storefront-backup-2026-12-09T09-00-00Z-def456.zip';
    const lacking = auto({ lacking: 10, lastWith: [kept] });
    const s = backupSummary(status({ automatic: lacking }));
    expect(s).toMatchObject({ tone: 'warn', title: 'The newest backup is missing 10 files the site uses.' });
    expect(s.advice).toBe(
      'The files are gone or damaged in the project: open Project health to put them back. The last backup made with them is kept as well until a backup has them again.'
    );
    expect(s.facts).toContainEqual({ label: 'With the missing files', value: kept, file: true });
    // Another verdict first: what is missing is still said whole, with what to do, and never called the last good one.
    const failed = backupSummary(status({ automatic: { ...lacking, failure: { message: 'The drive is full.', at: 0 } } }));
    expect(failed).toMatchObject({ tone: 'danger', title: 'The last automatic backup failed.' });
    expect(failed.advice).toBe(
      'The drive is full. The newest backup is also missing 10 files the site uses: open Project health to put them back. The last backup made with them is kept as well until a backup has them again.'
    );
    expect(failed.advice).not.toContain('last good backup');
    expect(failed.facts[0]).toMatchObject({ label: 'Newest backup', note: 'when last checked' });
    const held = { ...lacking, waiting: 'The AI is at work.' };
    expect(backupSummary(status({ automatic: held })).advice).toContain('The newest backup is also missing 10 files the site uses');
    expect(backupSummary(status({ automatic: { ...lacking, unrecorded: 'Couldn’t record it.' } })).advice).toContain(
      'The newest backup is also missing 10 files the site uses'
    );
  });

  it('names each backup kept for a file the newest lacks, and says how many none has (#6475)', () => {
    expect(lackingNote(1, ['b.zip'], 0)).toMatch(
      /Open Project health to put it back\. The last backup made with it, b\.zip, is kept as well until a backup has it again\.$/
    );
    expect(lackingNote(2, ['b.zip', 'a.zip'], 0)).toMatch(
      /The last backups made with them, b\.zip and a\.zip, are kept as well until a backup has them again\.$/
    );
    expect(lackingNote(3, ['b.zip'], 2)).toMatch(
      /The last backup made with some of them, b\.zip, is kept as well until a backup has them again\. No backup this computer made in the folder has the other 2\.$/
    );
    expect(lackingNote(5, ['d.zip', 'c.zip', 'b.zip', 'a.zip'], 1)).toContain(
      'The last backups made with some of them, d.zip, c.zip, b.zip and 1 more, are kept as well until a backup has them again. No backup this computer made in the folder has the other one.'
    );
    expect(lackingNote(1, [], 1)).toMatch(/put it back\. No backup this computer made in the folder has it\.$/);
    // In the status, the backups kept are a fact, labelled for whether they have all the files.
    const some = backupSummary(status({ automatic: auto({ lacking: 3, lastWith: ['b.zip'], unheld: 2 }) }));
    expect(some.facts).toContainEqual({ label: 'With some of them', value: 'b.zip', file: true });
    expect(some.advice).toContain('No backup this computer made in the folder has the other 2.');
    expect(backupSummary(status({ automatic: auto({ lacking: 1, unheld: 1 }) })).advice).toContain(
      'No backup this computer made in the folder has it.'
    );
  });

  it('says which backup kept for a file the newest lacks couldn’t be checked, beside the one before it (#6433)', () => {
    expect(lackingNote(2, ['b.zip', 'a.zip'], 0, ['b.zip'])).toMatch(
      /The last backups made with them, b\.zip and a\.zip, are kept as well until a backup has them again\. b\.zip couldn’t be read to check that it is undamaged: it may be held online only\.$/
    );
    expect(lackingNote(3, ['b.zip', 'a.zip'], 1, ['b.zip', 'a.zip'])).toContain(
      'b.zip and a.zip couldn’t be read to check that they are undamaged: they may be held online only. No backup this computer made in the folder has the other one.'
    );
    const one = backupSummary(status({ automatic: auto({ lacking: 2, lastWith: ['b.zip', 'a.zip'], unsure: ['b.zip'] }) }));
    expect(one.facts).toContainEqual({
      label: 'With the missing files',
      value: 'b.zip, a.zip',
      file: true,
      note: 'b.zip couldn’t be checked',
      noteWarn: true
    });
    const all = backupSummary(status({ automatic: auto({ lacking: 2, lastWith: ['b.zip', 'a.zip'], unsure: ['b.zip', 'a.zip'] }) }));
    expect(all.facts.at(-1)).toMatchObject({ note: 'they couldn’t be checked', noteWarn: true });
  });

  it('warns when nothing is kept off this computer, of the editable project', () => {
    const s = backupSummary(status());
    expect(s).toMatchObject({ tone: 'warn', title: 'Only on this computer.', facts: [], detail: '' });
    expect(s.advice).toContain('No backup or synced copy');
    expect(s.advice).not.toMatch(/\bGit\b/);
    expect(s.advice).toMatch(/the editable project goes with it\.$/);
  });

  it('is a copy off this computer for a Git remote or a synced folder, said as found, not as checked', () => {
    const git = backupSummary(status({ copies: [{ kind: 'git', host: 'github.com' }] }));
    expect(git).toMatchObject({ tone: 'ok', title: 'Pushed commits are kept off this computer.' });
    expect(git.advice).toContain('Commit and push to keep that copy up to date.');
    expect(backupSummary(status({ copies: [{ kind: 'synced', provider: 'Dropbox' }] }))).toMatchObject({
      tone: 'ok',
      title: 'The project folder syncs to Dropbox.',
      advice: 'The project folder is in Dropbox, which keeps a copy while it syncs.'
    });
  });

  it('is backed up off this computer only once a checked backup is in a folder on another drive or a synced one', () => {
    // Another drive answers losing this computer first, with the partition it isn't.
    const off = backupSummary(status({ automatic: auto() }));
    expect(off).toMatchObject({ tone: 'ok', title: 'Backed up to another drive.' });
    expect(off.advice).toBe(
      'If this computer is lost, they survive as long as that drive isn’t lost with it and is a drive of its own, not another partition of the project’s.'
    );
    // What there is to recover from, as facts.
    expect(off.facts).toEqual([
      { label: 'Newest backup', value: when(Date.UTC(2026, 11, 10, 9)) },
      { label: 'In the folder', value: '3 backups' }
    ]);
    // A cloud drive's folder: where they are, and what follows once they have synced, not that they have.
    expect(backupSummary(status({ automatic: auto({ provider: 'Dropbox' }) }))).toMatchObject({
      title: 'Backups are in Dropbox.',
      advice: 'Once they have synced, they can be recovered from another computer.'
    });
    // With a Git remote as well, the backups are still what is said first.
    expect(backupSummary(status({ automatic: auto(), copies: [{ kind: 'git', host: 'github.com' }] })).title).toBe(
      'Backed up to another drive.'
    );
    expect(backupsOffMachine(auto({ sameDisk: true, provider: 'iCloud Drive' }))).toBe(true);
    // None made yet, all gone from the folder, or the folder's drive unknown: not counted.
    expect(backupSummary(status({ automatic: auto({ lastAt: null, count: 0, newestFile: null }) }))).toMatchObject({
      tone: 'warn',
      title: 'The first backup is on its way.',
      facts: [{ label: 'Newest backup', value: 'None yet', warn: true }]
    });
    expect(backupSummary(status({ automatic: auto({ lastAt: null, count: 0, newestFile: null, running: true }) }))).toMatchObject({
      title: FIRST_MAKING,
      advice: '',
      facts: []
    });
    expect(backupSummary(status({ automatic: auto({ count: 0, newestAt: null, newestFile: null }) }))).toMatchObject({
      tone: 'warn',
      title: 'No backup is in the backup folder.'
    });
    expect(backupsOffMachine(auto({ sameDisk: null }))).toBe(false);
  });

  it('warns of backups on the same drive as the project, whatever else holds a copy, unless the folder syncs elsewhere', () => {
    const same = backupSummary(status({ automatic: auto({ sameDisk: true }) }));
    expect(same).toMatchObject({ tone: 'warn', title: 'Backups stay on this computer.', detail: '' });
    expect(same.advice).toBe(`${SAME_DRIVE} Choose a folder on another drive or in a cloud drive.`);
    // A Git remote holds pushed commits, not these backups: said after, in the detail, and the warning stays.
    const pushed = backupSummary(status({ automatic: auto({ sameDisk: true }), copies: [{ kind: 'git', host: 'github.com' }] }));
    expect(pushed).toMatchObject({ tone: 'warn', title: 'Backups stay on this computer.', advice: same.advice });
    expect(pushed.detail).toContain('Commit and push to keep that copy up to date.');
    expect(backupSummary(status({ automatic: auto({ sameDisk: true, provider: 'iCloud Drive' }) }))).toMatchObject({
      tone: 'ok',
      title: 'Backups are in iCloud Drive.'
    });
    // Open read-only: the backups already made, and no fix that can't be made here.
    const held = backupSummary(status({ automatic: auto({ sameDisk: true }), unavailable: 'This project is open read-only.' }));
    expect(held.title).toBe('Backups already made stay on this computer.');
    expect(held.advice).toBe(`This project is open read-only. ${SAME_DRIVE}`);
  });

  it('says the newest backup there is to recover from, apart from a newer one no longer in the folder (#6354)', () => {
    const lastAt = Date.UTC(2026, 11, 10, 19, 33, 35);
    const newestAt = Date.UTC(2026, 11, 10, 19, 33, 10);
    const moved = auto({ sameDisk: true, lastAt, newestAt, newerMissing: true, count: 1 });
    const said = `A newer one, made ${inSentence(lastAt)}, can’t be found unchanged in the folder.`;
    const s = backupSummary(status({ automatic: moved }));
    expect(s.advice).toContain(said);
    expect(s.facts).toEqual([
      { label: 'Newest backup', value: when(newestAt) },
      { label: 'In the folder', value: '1 backup' }
    ]);
    // As a later backup fails too, and neither is called the last good one.
    const failure = { message: 'The drive is full.', at: lastAt + 1e9 };
    expect(backupSummary(status({ automatic: { ...moved, failure } })).advice).toBe(`The drive is full. ${said}`);
    // What it lacks is said of it alone: the newer one may have been made with the files back in the project.
    const lacks = backupSummary(status({ automatic: { ...moved, lacking: 1, unheld: 1 } }));
    expect(lacks.title).toBe('The newest backup in the folder lacks files the site used.');
    expect(lacks.advice).toContain('was made without a file the site used then. No other backup in the folder has it.');
    expect(backupSummary(status({ automatic: { ...moved, lacking: 2, lastWith: ['a.zip'], failure } })).advice).toContain(
      'was made without 2 files the site used then. a.zip, also there, was made with them.'
    );
    const partly = { ...moved, lacking: 3, lastWith: ['b.zip', 'a.zip'], unheld: 1, unsure: ['b.zip'] };
    expect(backupSummary(status({ automatic: partly })).advice).toContain(
      'b.zip and a.zip, also there, were made with all but 1 of them. b.zip couldn’t be read to check that it is undamaged'
    );

    // None left: said first, though the folder is on the project's own drive, with when the last one was made.
    const none = { ...moved, newestAt: null, newestFile: null, newerMissing: false, count: 0 };
    const n = backupSummary(status({ automatic: none }));
    expect(n).toMatchObject({ tone: 'warn', title: 'No backup is in the backup folder.' });
    expect(n.advice).toBe(
      'Back up now makes one. The folder is on the same drive as the project, so a backup made there is lost with this computer. Choose a folder on another drive or in a cloud drive.'
    );
    expect(n.facts).toEqual([{ label: 'Last one made', value: when(lastAt) }]);
    // Another verdict first: that none is left is a fact of its own, never left to “Last one made”.
    const failed = backupSummary(status({ automatic: { ...none, failure } }));
    expect(failed).toMatchObject({ title: 'The last automatic backup failed.', advice: 'The drive is full.' });
    expect(failed.facts).toEqual([
      { label: 'In the folder', value: 'No backups', warn: true, note: 'when last checked' },
      { label: 'Last one made', value: when(lastAt) }
    ]);
    const waiting = backupSummary(status({ automatic: { ...none, waiting: 'The AI is at work.' } }));
    expect(waiting.title).toBe('A backup is due, but it is on hold.');
    expect(waiting.facts[0]).toEqual({ label: 'In the folder', value: 'No backups', warn: true });
    // Still none while the next is being made.
    const making = backupSummary(status({ automatic: { ...none, running: true } }));
    expect(making.title).toBe('No backup is in the backup folder.');
    expect(making.advice).toMatch(/^A backup is being made now\. Back up now makes one\./);
    // Backups there, on a drive that couldn’t be told from the project’s: neither none nor the first.
    expect(backupSummary(status({ automatic: auto({ sameDisk: null }) })).title).toBe('Backups may stay on this computer.');
  });

  it('says a failure first, with when the newest backup was made as last seen', () => {
    const lastAt = Date.UTC(2026, 11, 9, 14, 30);
    const s = backupSummary(
      status({
        copies: [{ kind: 'git', host: 'github.com' }],
        automatic: auto({ lastAt, failure: { message: 'The drive is gone.', at: lastAt + 1e9 } })
      })
    );
    expect(s).toMatchObject({ tone: 'danger', title: 'The last automatic backup failed.' });
    expect(s.advice).toMatch(/^The drive is gone\./);
    expect(s.facts).toEqual([
      { label: 'Newest backup', value: when(lastAt), note: 'when last checked' },
      { label: 'In the folder', value: '3 backups', note: 'when last checked' }
    ]);
    // On the card, its own Back up now is the way to try again.
    expect(backupSummary(status({ automatic: auto({ failure: { message: 'Gone.', at: 1 } }) }), { card: true }).advice).toBe(
      'Gone. Back up now tries again.'
    );
    // Failing before any backup: no newest one is named.
    expect(backupSummary(status({ automatic: auto({ lastAt: null, failure: { message: 'Gone.', at: 1 } }) }))).toMatchObject({
      advice: 'Gone.',
      facts: [{ label: 'Newest backup', value: 'None yet', warn: true }]
    });
  });

  it('says records that can’t be read as what the owner can count on, with the reason after it (#6462)', () => {
    const unreadable = 'This computer’s backup settings couldn’t be read (the file isn’t whole).';
    const s = backupSummary(status({ unreadable, automatic: auto() }), { card: true });
    expect(s).toMatchObject({ tone: 'danger', title: 'Backup settings can’t be changed for now.', detail: unreadable });
    expect(s.advice).toBe(
      'The backups already made stay in their folder, and the settings are read again shortly. Until then, the settings below are the ones last read.'
    );
    expect(backupSummary(status({ unreadable })).advice).not.toContain('settings below');
  });

  it('says a number to keep that can’t be used beside the choice on the card, and in the status elsewhere (#6459)', () => {
    const s = status({ automatic: auto({ keep: null }) });
    expect(backupSummary(s).advice).toContain('No backup is removed until you choose how many to keep in Backup settings');
    expect(backupSummary(s, { card: true }).advice).not.toContain('how many to keep');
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
      status({ automatic: auto({ sameDisk: true }), copies: [{ kind: 'git', host: 'github.com' }] }),
      status({ automatic: auto({ failure: { message: 'Gone.', at: 1 } }) }),
      status({ automatic: auto({ newestAt: 1, newerMissing: true }) }),
      status({ automatic: auto({ newestAt: null, newestFile: null, count: 0 }) }),
      status({ automatic: auto({ lacking: 2, lastWith: ['b.zip', 'a.zip'], unsure: ['b.zip'] }) })
    ];
    for (const s of all) {
      const { title, advice, detail, facts } = backupSummary(s);
      const said = [title, advice, detail, ...facts.flatMap((f) => [f.label, f.value, f.note ?? ''])].join(' ');
      // The folder's path aside, which is a path.
      expect(said.replaceAll('/Volumes/Backup', '')).not.toMatch(/[·•|]| [-–—/] /);
    }
  });
});
