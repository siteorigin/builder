import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dropPageFolder } from '../driver/page-folder';
import {
  expectedChips,
  folderEvidence,
  folderInput,
  plannedFolder,
  requireSitePages,
  stagePageFolder,
  writerFolder
} from '../../scripts/learning/page-folder';

let work: string;
let root: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'so-page-training-'));
  root = join(work, 'teacher-folders', 'walk');
  mkdirSync(join(root, 'images'), { recursive: true });
  writeFileSync(join(root, 'walk.md'), '# The walk\n\n![Pier](images/photo.jpg)');
  writeFileSync(join(root, 'images/photo.jpg'), 'image-body');
  writeFileSync(join(root, '.other.md'), 'private');
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

it('checks the staged originals for site work before either the writer or a batch can use the folder', async () => {
  await expect(writerFolder(work, ['design-page'], undefined)).resolves.toBeUndefined();
  for (const tasks of [['design-page'], ['folder-site', 'folder-page'], ['folder-site', 'design-page']])
    await expect(writerFolder(work, tasks, 'walk')).rejects.toThrow(/--page-folder/);
  await expect(writerFolder(work, ['folder-site'], undefined)).rejects.toThrow(/--page-folder/);
  const one = await writerFolder(work, ['folder-page'], 'walk');
  expect(one).toEqual(await folderInput(work, 'walk'));
  await expect(writerFolder(work, ['folder-site'], 'walk')).rejects.toThrow(/two.*Markdown/i);
  expect(() => requireSitePages(one!)).toThrow(/two.*Markdown/i);
  writeFileSync(join(root, 'about.markdown'), '# About');
  const site = (await writerFolder(work, ['folder-site'], 'walk'))!;
  expect(site.files.map((f) => f.name)).toEqual(['about.markdown', 'walk.md']);
  expect(site.attachmentNames).toBeUndefined();
  expect(expectedChips(site)).toEqual(['about.markdown', 'walk.md', 'Page pictures.json']);
  expect(folderEvidence(site, 'folder-site')).toContain('About');
  expect(folderEvidence(site, 'folder-site')).toMatch(/site folder/);
  expect(folderEvidence(site, 'folder-site')).not.toMatch(/image-body|private|teacher-folders|what the page is for/);
});

it('signs and stages all source pages while waiting for only the chips the importer actually creates', async () => {
  for (const name of ['about.md', 'contact.md', 'visit.md']) writeFileSync(join(root, name), '# ' + name);
  const site = (await writerFolder(work, ['folder-site'], 'walk'))!;
  expect(site.files.map((f) => f.name)).toEqual(['about.md', 'contact.md', 'visit.md', 'walk.md']);
  expect(site.attachmentNames).toEqual(['Site pages.md']);
  expect(expectedChips(site)).toEqual(['Site pages.md', 'Page pictures.json']);
  const collection = join(work, 'collection');
  const dest = await stagePageFolder(site, collection);
  for (const f of site.files) expect(existsSync(join(dest, f.name))).toBe(true);
  expect(existsSync(join(dest, 'Site pages.md'))).toBe(false);
  expect(folderEvidence(site, 'folder-site')).toContain('visit.md');
  writeFileSync(join(root, 'visit.md'), '# Updated');
  await expect(folderInput(work, 'walk', site.sha256)).rejects.toThrow(/changed/);
  expect((await plannedFolder(work, collection, site)).sha256).toEqual(site.sha256);
});

it('drops the chosen directory at the visible composer and detaches the CDP session even on failure', async () => {
  const send = vi.fn(async (_method: string, _params: unknown) => {});
  const detach = vi.fn(async () => {});
  const page = {
    getByRole: vi.fn(() => ({
      scrollIntoViewIfNeeded: async () => {},
      boundingBox: async () => ({ x: 10, y: 20, width: 100, height: 30 })
    })),
    context: () => ({ newCDPSession: async () => ({ send, detach }) })
  };
  const target = page as unknown as Parameters<typeof dropPageFolder>[0];
  await dropPageFolder(target, root);
  expect(page.getByRole).toHaveBeenCalledWith('textbox', { name: 'Message', exact: true });
  expect(send.mock.calls).toEqual(
    ['dragEnter', 'dragOver', 'drop'].map((type) => [
      'Input.dispatchDragEvent',
      { type, x: 60, y: 35, data: { files: [root], items: [], dragOperationsMask: 1 } }
    ])
  );
  expect(detach).toHaveBeenCalledTimes(1);
  send.mockRejectedValueOnce(new Error('closed'));
  await expect(dropPageFolder(target, root)).rejects.toThrow('closed');
  expect(detach).toHaveBeenCalledTimes(2);
});

it('binds the writer evidence and headless chooser to the exact files and refuses a changed picture', async () => {
  const first = await folderInput(work, 'walk');
  expect(folderEvidence(first)).toContain('The walk');
  expect(folderEvidence(first)).toContain('images/photo.jpg');
  expect(folderEvidence(first)).not.toMatch(/image-body|private|teacher-folders/);
  expect(expectedChips(first)).toEqual(['walk.md', 'Page pictures.json']);
  const to = join(work, 'copy');
  await stagePageFolder(first, to);
  expect((await folderInput(to, 'walk')).sha256).toBe(first.sha256);
  writeFileSync(join(root, 'images/photo.jpg'), 'different');
  await expect(folderInput(work, 'walk', first.sha256)).rejects.toThrow(/changed/);
  await expect(stagePageFolder(first, join(work, 'other'))).rejects.toThrow(/changed/);
});
it('detects changed words and rejects arbitrary paths or symlinked material roots', async () => {
  const first = await folderInput(work, 'walk');
  writeFileSync(join(root, 'walk.md'), '# Other');
  await expect(folderInput(work, 'walk', first.sha256)).rejects.toThrow(/changed/);
  await expect(folderInput(work, '../walk')).rejects.toThrow();
  symlinkSync(root, join(work, 'teacher-folders', 'other'), 'dir');
  await expect(folderInput(work, 'other')).rejects.toThrow(/links/);
});
it('waits for the visible gallery list for folders over the chip limit', async () => {
  for (let i = 0; i < 5; i++) writeFileSync(join(root, 'images', i + '.jpg'), 'photo');
  expect(expectedChips(await folderInput(work, 'walk'))).toEqual(['walk.md', 'Page pictures.json']);
});
it('refuses ambiguous truncated Markdown names in a batch before a writer sees them', async () => {
  writeFileSync(join(root, 'x'.repeat(206) + '.md'), 'another');
  await expect(folderInput(work, 'walk')).rejects.toThrow(/shorter/);
});
it('leaves the collection folder free to retry when staging fails, and never overwrites existing evidence', async () => {
  const first = await folderInput(work, 'walk');
  const out = join(work, 'set');
  await expect(stagePageFolder({ ...first, sha256: '0'.repeat(64) }, out)).rejects.toThrow(/changed/);
  expect(existsSync(join(out, 'teacher-folders', 'walk'))).toBe(false);
  await stagePageFolder(first, out);
  await expect(stagePageFolder(first, out)).rejects.toThrow();
  expect((await folderInput(out, first.name)).sha256).toBe(first.sha256);
});
it('uses the collection copy for retries and refuses to substitute a working copy if that evidence changes', async () => {
  const first = await folderInput(work, 'walk');
  const out = join(work, 'collection');
  expect((await plannedFolder(work, out, first)).source).toBe(first.source);
  const stored = await stagePageFolder(first, out);
  writeFileSync(join(stored, 'walk.md'), 'mutated');
  await expect(plannedFolder(work, out, first)).rejects.toThrow(/changed/);
  writeFileSync(join(stored, 'walk.md'), first.files[0].text);
  rmSync(root, { recursive: true });
  expect((await plannedFolder(work, out, first)).source).toBe(stored);
  await expect(stagePageFolder({ ...first, name: '../walk' }, out)).rejects.toThrow(/short name/);
});
