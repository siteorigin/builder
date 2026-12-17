import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archiveCollection, archiveFolder, archiveWriterFiles, trainingStorage, inTrainingFolder } from '../../scripts/learning/archive';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-archive-'));
  dirs.push(dir);
  const source = join(dir, 'source');
  const root = join(dir, 'training');
  for (const folder of ['judged', 'recordings', 'work']) mkdirSync(join(source, folder), { recursive: true });
  writeFileSync(join(source, 'collection.lock'), '111\n');
  writeFileSync(join(source, 'judged', 'examples.jsonl'), 'one\r\ntwo\n');
  writeFileSync(join(source, 'recordings', 'raw.jsonl'), 'all\n');
  return { root, source };
}

describe('private storage for batches and author requests', () => {
  it('uses the configured volume for active data and archives, preserves input access and creates nothing during planning', async () => {
    const { root, source } = setup();
    const local = join(source, '.tmp');
    mkdirSync(join(local, 'teacher-tasks'), { recursive: true });
    const earlier = join(local, 'teacher-tasks', 'earlier.json');
    writeFileSync(earlier, '{}');
    const normal = await trainingStorage(source);
    expect(normal.work).toBe(local);
    mkdirSync(root);
    writeFileSync(join(local, 'teacher-storage'), root + '\n');
    const selected = await trainingStorage(source);
    expect(selected.archive).toBe(root);
    expect(selected.work).toBe(join(root, '.tmp'));
    expect(existsSync(selected.work)).toBe(false);
    expect(await inTrainingFolder(selected, 'teacher-tasks', earlier)).toBe(true);
    expect(await inTrainingFolder(selected, 'teacher-runs', earlier)).toBe(false);
    const project = join(selected.work, 'teacher-runs', 'new');
    mkdirSync(project, { recursive: true });
    expect(await inTrainingFolder(selected, 'teacher-runs', project)).toBe(true);
    expect(await inTrainingFolder(selected, 'teacher-runs', root)).toBe(false);
  });
  it('stops for an absent drive, relative settings, files or linked work folders instead of falling back', async () => {
    const { root, source } = setup();
    const config = join(source, '.tmp', 'teacher-storage');
    mkdirSync(join(source, '.tmp'));
    writeFileSync(config, root);
    await expect(trainingStorage(source)).rejects.toThrow(/unavailable/);
    expect(existsSync(root)).toBe(false);
    for (const value of ['', 'relative', 'a\nb', '/']) {
      writeFileSync(config, value);
      await expect(trainingStorage(source)).rejects.toThrow(/absolute/);
    }
    writeFileSync(config, root);
    writeFileSync(root, 'file');
    await expect(trainingStorage(source)).rejects.toThrow(/directory/);
    rmSync(root);
    mkdirSync(root);
    symlinkSync(source, join(root, '.tmp'), 'dir');
    await expect(trainingStorage(source)).rejects.toThrow(/directory/);
    rmSync(join(root, '.tmp'));
    mkdirSync(join(root, '.tmp'));
    symlinkSync(source, join(root, '.tmp', 'teacher-runs'), 'dir');
    await expect(trainingStorage(source)).rejects.toThrow(/directory/);
  });
});

describe('archiving a finalized teacher collection', () => {
  it('copies every training file byte for byte except the active lock and refuses to overwrite it later', async () => {
    const { root, source } = setup();
    const dest = await archiveFolder(root, 'pilot');
    expect(existsSync(root)).toBe(false);
    expect(await archiveCollection(source, root, 'pilot')).toBe(dest);
    const copy = join(dest, 'collection');
    expect(readdirSync(copy).sort()).toEqual(['judged', 'recordings', 'work']);
    const sums = readFileSync(join(dest, 'collection.sha256'), 'utf8').trim().split('\n');
    expect(sums).toHaveLength(2);
    for (const line of sums) {
      const [hash, file] = line.split('  ');
      const bytes = readFileSync(join(dest, file));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
      expect(bytes).toEqual(readFileSync(join(source, file.slice('collection/'.length))));
      if (process.platform !== 'win32') expect(statSync(join(dest, file)).mode & 0o077).toBe(0);
    }
    expect(readFileSync(join(source, 'collection.lock'), 'utf8')).toBe('111\n');
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/already/);
  });

  it('leaves Finder metadata untouched without confusing it with a running session or training data', async () => {
    const { root, source } = setup();
    for (const folder of ['', 'work', 'judged', 'recordings']) writeFileSync(join(source, folder, '.DS_Store'), 'Finder');
    writeFileSync(join(source, 'recordings', '.real.jsonl'), 'real');
    const dest = await archiveCollection(source, root, 'pilot');
    for (const folder of ['', 'work', 'judged', 'recordings']) {
      expect(readFileSync(join(source, folder, '.DS_Store'), 'utf8')).toBe('Finder');
      expect(existsSync(join(dest, 'collection', folder, '.DS_Store'))).toBe(false);
    }
    const sums = readFileSync(join(dest, 'collection.sha256'), 'utf8');
    expect(sums).not.toContain('.DS_Store');
    expect(sums).toContain('collection/recordings/.real.jsonl');
  });

  it('still stops for other hidden files, directories and links in the work folder', async () => {
    const { root, source } = setup();
    const marker = join(source, 'work', '.DS_Store');
    mkdirSync(marker);
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/not empty/);
    rmSync(marker, { recursive: true });
    symlinkSync(join(source, 'judged'), marker, 'junction');
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/not empty/);
    rmSync(marker);
    writeFileSync(join(source, 'work', '.session'), 'working');
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/not empty/);
  });

  it('keeps the verified archive independent if a working collection receives another attempt', async () => {
    const { root, source } = setup();
    const dest = await archiveCollection(source, root, 'snapshot');
    writeFileSync(join(source, 'recordings', 'raw.jsonl'), 'another\n', { flag: 'a' });
    expect(readFileSync(join(dest, 'collection', 'recordings', 'raw.jsonl'), 'utf8')).toBe('all\n');
  });

  it('archives both private writer files intact beside a collection and refuses collisions', async () => {
    const { root, source } = setup();
    const tasks = join(source, 'writer.json');
    const traces = tasks + '.reasoning.jsonl';
    writeFileSync(tasks, '{}\n');
    await expect(archiveWriterFiles(tasks, root, 'pilot')).rejects.toThrow();
    expect(existsSync(join(root, 'pilot', 'writer.json'))).toBe(false);
    writeFileSync(traces, '{"rawOnly":true}\n');
    const dest = await archiveWriterFiles(tasks, root, 'pilot');
    expect(dest).toBe(join(root, 'pilot'));
    const copy = join(dest, 'writer.json');
    for (const suffix of ['', '.reasoning.jsonl']) {
      expect(readFileSync(copy + suffix)).toEqual(readFileSync(tasks + suffix));
      if (process.platform !== 'win32') expect(statSync(copy + suffix).mode & 0o077).toBe(0);
    }
    writeFileSync(tasks, 'different');
    await expect(archiveWriterFiles(tasks, root, 'pilot')).rejects.toThrow();
    expect(readFileSync(copy, 'utf8')).toBe('{}\n');
    expect(await archiveCollection(source, root, 'pilot')).toBe(dest);
    expect(readFileSync(copy, 'utf8')).toBe('{}\n');
  });

  it('leaves work folders and links out and publishes no partial archive', async () => {
    const { root, source } = setup();
    await expect(archiveFolder(root, '../escape')).rejects.toThrow(/label/);
    const session = join(source, 'work', 'active');
    mkdirSync(session);
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/not empty/);
    rmSync(session, { recursive: true });
    symlinkSync(join(source, 'judged'), join(source, 'recordings', 'link'), 'junction');
    await expect(archiveCollection(source, root, 'pilot')).rejects.toThrow(/link/);
    expect(readdirSync(join(root, 'pilot'))).toEqual([]);
  });
});
