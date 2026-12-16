import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { expectedChips, folderEvidence, folderInput, plannedFolder, stagePageFolder } from '../../scripts/learning/page-folder';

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
